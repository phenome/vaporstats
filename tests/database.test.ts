import { closeSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import fs from "node:fs";
import { spyOn, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { closeDb, createDailySnapshot, getDb } from "../src/lib/db";
import { applyMigrations, DRIZZLE_MIGRATION_TABLE, MIGRATION_TABLE } from "../src/lib/migrations";
import type { AppDatabase } from "../src/lib/db";
import { getPlayerScoreHistory, getReviewBuckets, type StoredReviewBucket, type StoredScoreHistory, type StoredScoreState } from "../src/lib/reception-store";
import { upgradeRetainedPlayerScores } from "../src/lib/player-score-upgrade";

const originalDatabasePath = process.env.DATABASE_PATH;
const originalSnapshotDirectory = process.env.DATABASE_SNAPSHOT_DIR;
const migrationDirectory = resolve(import.meta.dir, "../migrations");
const migrationJournal = JSON.parse(
  readFileSync(join(migrationDirectory, "meta", "_journal.json"), "utf8")
) as { entries: { tag: string }[] };
const migrationNames = migrationJournal.entries.map((entry) => entry.tag + ".sql");

function createLegacyDatabase(appliedCount: number): Database {
  const databasePath = process.env.DATABASE_PATH;
  if (!databasePath) throw new Error("DATABASE_PATH is required for this test");
  mkdirSync(dirname(databasePath), { recursive: true });
  const database = new Database(databasePath);
  database.exec(
    "CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
  );
  for (const migrationName of migrationNames.slice(0, appliedCount)) {
    database.exec(readFileSync(join(migrationDirectory, migrationName), "utf8"));
    database.query("INSERT INTO schema_migrations (name) VALUES (?)").run(migrationName);
  }
  return database;
}

/** Restores a managed snapshot the way an operator would and opens the result. */
function openCompressedSnapshot(archive: string | number): Database {
  const directory = mkdtempSync(join(tmpdir(), "vaporstats-restore-"));
  const restored = join(directory, "restored.sqlite");
  writeFileSync(restored, Bun.zstdDecompressSync(readFileSync(archive)));
  const database = new Database(restored, { readonly: true });
  database.query("SELECT 1 FROM sqlite_schema").get();
  // The open connection keeps reading the unlinked file.
  rmSync(directory, { recursive: true });
  return database;
}

async function addRetainedScore(
  db: AppDatabase,
  appid: number,
  positive: number,
  total: number,
  score: number,
  formulaVersion = "steam-player-v1",
): Promise<void> {
  await db.prepare("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)").bind(appid, `Game ${appid}`, `game-${appid}`).run();
  await db.prepare(
    `INSERT INTO player_score_history
     (appid, observed_at, score, formula_version, current_positive_count, current_total_count,
      historical_positive_count, historical_total_count, current_window_start, current_window_end,
      historical_window_start, historical_window_end, current_evidence_intervals, historical_evidence_intervals,
      current_evidence_observed_at, provenance)
     VALUES (?, '2026-09-29T10:45:00.003Z', ?, ?, ?, ?, 0, 0,
      '2026-07-01T10:45:00.003Z', '2026-09-29T10:45:00.003Z',
      '2026-04-02T10:45:00.003Z', '2026-07-01T10:45:00.003Z', ?, '[]',
      '2026-09-29T10:45:00.003Z', '{"legacy":"retained"}')`,
  ).bind(appid, score, formulaVersion, positive, total, JSON.stringify([
    { start: "2026-09-26T00:00:00.000Z", end: "2026-09-27T00:00:00.000Z", granularity: "day" },
  ])).run();
  await db.prepare(
    "INSERT INTO player_score_state (appid, latest_score_history_id) SELECT appid, id FROM player_score_history WHERE appid = ?",
  ).bind(appid).run();
}

describe("Bun SQLite persistence", () => {
  let temporaryDirectory: string;

  beforeEach(async () => {
    await closeDb();
    temporaryDirectory = mkdtempSync(join(tmpdir(), "vaporstats-db-test-"));
    process.env.DATABASE_PATH = join(temporaryDirectory, "nested", "vaporstats.sqlite");
    process.env.DATABASE_SNAPSHOT_DIR = join(temporaryDirectory, "snapshots");
  });

  afterEach(async () => {
    await closeDb();
    if (originalDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = originalDatabasePath;
    if (originalSnapshotDirectory === undefined) delete process.env.DATABASE_SNAPSHOT_DIR;
    else process.env.DATABASE_SNAPSHOT_DIR = originalSnapshotDirectory;
    rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  test("opens an empty file with every migration applied once", async () => {
    const db = await getDb();
    const tables = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all<{ name: string }>();
    const migrations = await db
      .prepare("SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at")
      .all<{ hash: string; created_at: number }>();

    expect(tables.results.map((row) => row.name)).toEqual([
      DRIZZLE_MIGRATION_TABLE,
      "app_facet_memberships",
      "app_facets",
      "app_prices",
      "app_relationships",
      "app_release_events",
      "app_release_plans",
      "apps",
      "checkpoints",
      "critic_records",
      "media_article_extractions",
      "media_discovery_attempts",
      "media_discovery_progress",
      "media_discovery_runs",
      "media_enrollments",
      "media_game_embeddings",
      "media_game_overviews",
      "media_preview_occurrences",
      "media_preview_rejections",
      "media_processing_attempts",
      "media_processing_authorizations",
      "media_processing_jobs",
      "media_sources",
      "media_tag_memberships",
      "media_watch_coverage",
      "media_watches",
      "observations",
      "player_daily_requests",
      "player_rollups",
      "player_score_history",
      "player_score_state",
      "price_history",
      "reception_collection_failures",
      "reception_publication_builds",
      "reception_publication_current",
      "reception_publication_months",
      "reception_publication_revisions",
      "reception_publication_state",
      "release_facts",
      "review_buckets",
      "review_sources",
      "review_summary_snapshots",
      "steam_events",
      "tracked_games",
    ]);
    const appColumns = await db.prepare("PRAGMA table_info(apps)").all<{ name: string }>();
    expect(appColumns.results.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        "has_left_early_access",
        "metacritic_score",
        "metacritic_url",
        "metacritic_observed_at",
      ]),
    );
    const releasePlanColumns = await db
      .prepare("PRAGMA table_info(app_release_plans)")
      .all<{ name: string }>();
    expect(releasePlanColumns.results.map((column) => column.name)).toEqual(
      expect.arrayContaining(["id", "appid", "expected_date", "observed_at"]),
    );
    const authorizationColumns = await db
      .prepare("PRAGMA table_info(media_processing_authorizations)")
      .all<{ name: string; type: string; notnull: number }>();
    const billingConfirmationColumn = authorizationColumns.results.find(
      (column) => column.name === "billing_confirmation"
    );
    expect(billingConfirmationColumn).toBeDefined();
    expect(billingConfirmationColumn?.type.toLowerCase()).toBe("text");
    const embeddingColumns = await db.prepare("PRAGMA table_info(media_game_embeddings)").all<{ name: string }>();
    expect(embeddingColumns.results.map((column) => column.name)).toEqual(expect.arrayContaining([
      "appid",
      "dimension",
      "input_identity",
      "overview_input_identity",
      "model",
      "dimensions",
      "config_version",
      "vector",
      "active",
    ]));
    const obsoleteTables = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?)")
      .bind("media_article_embeddings", "media_game_matches")
      .all<{ name: string }>();
    expect(obsoleteTables.results).toEqual([]);
    expect(billingConfirmationColumn?.notnull).toBe(0);
    expect(migrations.results).toHaveLength(migrationNames.length);
  });
  test("keeps reception scope predicates and numeric aggregates covered without payload columns", async () => {
    const db = await getDb();
    const indexColumns = async (table: string): Promise<string[][]> => {
      const rows = await db.prepare(`
        SELECT indexes.name AS index_name, columns.name AS column_name
        FROM pragma_index_list(?) AS indexes
        JOIN pragma_index_info(indexes.name) AS columns
        ORDER BY indexes.name, columns.seqno
      `).bind(table).all<{ index_name: string; column_name: string }>();
      const indexes = new Map<string, string[]>();
      for (const row of rows.results) {
        const columns = indexes.get(row.index_name) ?? [];
        columns.push(row.column_name);
        indexes.set(row.index_name, columns);
      }
      return [...indexes.values()];
    };
    const appIndexes = await indexColumns("apps");
    expect(appIndexes.some((columns) =>
      ["is_eligible", "is_playable", "parent_appid", "release_status", "appid", "is_early_access"]
        .every((column) => columns.includes(column))
      && !columns.some((column) => ["description", "header_lqip", "icon_lqip"].includes(column)),
    )).toBe(true);
    const currentIndexes = await indexColumns("reception_publication_current");
    expect(currentIndexes.some((columns) =>
      columns.slice(0, 3).join(",") === "build_id,type,appid"
      && ["metric_value", "qualifying_reviews", "source_timestamp"].every((column) => columns.includes(column))
      && !columns.some((column) => ["metric_json", "population_json", "history_key"].includes(column)),
    )).toBe(true);
    expect(currentIndexes.some((columns) =>
      columns.slice(0, 5).join(",") === "build_id,type,metric_value,qualifying_reviews,appid",
    )).toBe(true);
  });
  test("enforces game embedding identity, vector, and foreign-key constraints", async () => {
    const db = await getDb();
    await db
      .prepare("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)")
      .bind(30, "Embedding Test", "embedding-test")
      .run();
    const vector = new Uint8Array(3072 * Float32Array.BYTES_PER_ELEMENT);
    const insert = db
      .prepare(
        "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(30, "gameplay", "input-a", "overview-a", "gemini-embedding-2", 3072, "config-a", vector, 1);

    await insert.run();
    await expect(
      db
        .prepare(
          "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
        )
        .bind(
          30,
          "story_world",
          "input-text-vector",
          "overview-a",
          "gemini-embedding-2",
          3072,
          "config-a",
          "x".repeat(12288),
        )
        .run(),
    ).rejects.toThrow();
    await expect(
      db
        .prepare(
          "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)",
        )
        .bind(30, "gameplay", "input-b", "overview-a", "gemini-embedding-2", 3072, "config-a", vector)
        .run(),
    ).rejects.toThrow();
    await db
      .prepare(
        "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)",
      )
      .bind(30, "gameplay", "input-a", "overview-a", "old-model", 3072, "old-config", vector)
      .run();
    await expect(
      db
        .prepare(
          "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(30, "invalid", "input-c", "overview-a", "gemini-embedding-2", 3072, "config-a", vector)
        .run(),
    ).rejects.toThrow();
    await expect(
      db
        .prepare(
          "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(30, "story_world", "input-d", "overview-a", "gemini-embedding-2", 1536, "config-a", vector)
        .run(),
    ).rejects.toThrow();
    await expect(
      db
        .prepare(
          "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(30, "story_world", "input-e", "overview-a", "gemini-embedding-2", 3072, "config-a", new Uint8Array(4))
        .run(),
    ).rejects.toThrow();
    await expect(
      db
        .prepare(
          "INSERT INTO media_game_embeddings (appid, dimension, input_identity, overview_input_identity, model, dimensions, config_version, vector) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(999, "story_world", "input-f", "overview-a", "gemini-embedding-2", 3072, "config-a", vector)
        .run(),
    ).rejects.toThrow();
  });

  test("persists rows after reopening the same file without replaying migrations", async () => {
    const db = await getDb();
    await db
      .prepare("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)")
      .bind(10, "Persistence Test", "persistence-test")
      .run();
    await db
      .prepare("INSERT INTO app_release_plans (appid, expected_date, observed_at) VALUES (?, ?, ?)")
      .bind(10, "2026-10-01", "2026-09-05T00:00:00.000Z")
      .run();
    await db
      .prepare("INSERT INTO media_discovery_runs (pass, identity_key, selected_games, status) VALUES ('initial', ?, ?, 'running')")
      .bind("initial:reopen", "[10]")
      .run();
    const mediaRun = await db
      .prepare("SELECT id FROM media_discovery_runs WHERE identity_key = ?")
      .bind("initial:reopen")
      .first<{ id: number }>();
    if (!mediaRun) throw new Error("media run was not persisted");
    await db
      .prepare("INSERT INTO media_discovery_progress (run_id, appid, pass, outlet, status) VALUES (?, ?, 'initial', 'IGN', 'completed')")
      .bind(mediaRun.id, 10)
      .run();
    await db
      .prepare("INSERT INTO media_sources (appid, pass, original_url, title, outlet, retrieved_at, type) VALUES (?, 'initial', ?, ?, 'IGN', ?, 'review')")
      .bind(10, "https://ign.com/articles/persistence", "Persistence Review", "2026-09-05T00:00:00.000Z")
      .run();
    await closeDb();

    const reopened = await getDb();
    const row = await reopened
      .prepare("SELECT name FROM apps WHERE appid = ?")
      .bind(10)
      .first<{ name: string }>();
    const releasePlan = await reopened
      .prepare("SELECT appid, expected_date, observed_at FROM app_release_plans WHERE appid = ?")
      .bind(10)
      .first<{ appid: number; expected_date: string; observed_at: string }>();
    const mediaSource = await reopened
      .prepare("SELECT appid, original_url, title, outlet, type FROM media_sources WHERE appid = ?")
      .bind(10)
      .first<{ appid: number; original_url: string; title: string; outlet: string; type: string }>();
    const migrations = await reopened
      .prepare("SELECT hash FROM __drizzle_migrations ORDER BY created_at")
      .all<{ hash: string }>();
    expect(row).toEqual({ name: "Persistence Test" });
    expect(releasePlan).toEqual({
      appid: 10,
      expected_date: "2026-10-01",
      observed_at: "2026-09-05T00:00:00.000Z",
    });
    expect(mediaSource).toEqual({
      appid: 10,
      original_url: "https://ign.com/articles/persistence",
      title: "Persistence Review",
      outlet: "IGN",
      type: "review",
    });
    expect(migrations.results).toHaveLength(migrationNames.length);
  });

  test("adopts the legacy ledger without replaying applied SQL or losing rows", async () => {
    const cleanupMigrationIndex = migrationJournal.entries.findIndex(
      (entry) => entry.tag === "0014_stiff_longshot"
    );
    if (cleanupMigrationIndex < 1) throw new Error("Migration cleanup baseline is missing");
    const legacy = createLegacyDatabase(cleanupMigrationIndex);
    legacy
      .query("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)")
      .run(11, "Adopted Row", "adopted-row");
    legacy
      .query(
        "INSERT INTO media_sources (appid, pass, original_url, title, outlet, retrieved_at, type) VALUES (?, 'initial', ?, ?, 'IGN', ?, 'review')"
      )
      .run(11, "https://ign.com/articles/adopted", "Adopted Review", "2026-09-05T00:00:00.000Z");
    legacy
      .query(
        "INSERT INTO media_discovery_runs (pass, identity_key, selected_games, status) VALUES ('initial', ?, ?, 'completed')"
      )
      .run("adopted-media-run", "[11]");
    const source = legacy
      .query<{ id: number }, [number]>("SELECT id FROM media_sources WHERE appid = ?")
      .get(11);
    const run = legacy
      .query<{ id: number }, [string]>("SELECT id FROM media_discovery_runs WHERE identity_key = ?")
      .get("adopted-media-run");
    if (!source || !run) throw new Error("legacy media fixture was not created");
    legacy
      .query(
        "INSERT INTO media_processing_jobs (run_id, stage, appid, dimension, source_id, request_key, input_identity, model, config_version, max_input_tokens, max_output_tokens, reserved_microusd, charged_microusd, reservation_active, status, output_json) VALUES (?, 'explanation', ?, 'story_world', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'succeeded', ?)",
      )
      .run(
        run.id,
        11,
        source.id,
        "adopted-processing-job",
        "adopted-input",
        "gemini-3.1-flash-lite",
        "adopted-config",
        10,
        20,
        500,
        450,
        JSON.stringify({ trait: "legacy pair trait", explanation: "legacy generated pair prose" }),
      );
    const migrationJobs = legacy.query(
      "INSERT INTO media_processing_jobs (run_id, stage, appid, dimension, source_id, request_key, input_identity, model, config_version, max_input_tokens, max_output_tokens, reserved_microusd, charged_microusd, reservation_active, status, error, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const job of [
      ["embedding", 11, "gameplay", source.id, "legacy-embedding-reservation", "legacy-embedding-input", "legacy-embedding-model", "media-embedding-legacy", 600, null, 1, "reserved", null, null],
      ["explanation", 11, "story_world", source.id, "legacy-explanation-reservation", "legacy-explanation-input", "gemini-3.1-flash-lite", "media-explanation-legacy", 700, null, 1, "reserved", null, null],
      ["synthesis", 11, "story_world", null, "legacy-synthesis-v4-reservation", "legacy-synthesis-input", "gemini-3.1-flash-lite", "media-synthesis-2026-09-13-v4", 800, 123, 1, "reserved", null, null],
      ["embedding", 11, "gameplay", null, "embedding:11:gameplay:current-overview-input:current-embedding-input", "current-embedding-input", "gemini-embedding-2", "media-embedding-2026-09-13-v1", 900, null, 1, "reserved", null, null],
      ["embedding", 11, null, null, "invalid-current-aggregate-embedding-reservation", "invalid-current-embedding-input", "gemini-embedding-2", "media-embedding-2026-09-13-v1", 950, null, 1, "reserved", null, null],
      ["extraction", 11, null, source.id, "current-extraction-reservation", "current-extraction-input", "gemini-3.1-flash-lite", "media-extraction-2026-09-13-v3", 1000, null, 1, "reserved", null, null],
      ["synthesis", 11, "story_world", null, "current-synthesis-reservation", "current-synthesis-input", "gemini-3.1-flash-lite", "media-synthesis-2026-09-13-v5", 1100, null, 1, "reserved", null, null],
      ["embedding", 11, "gameplay", source.id, "submitted-legacy-embedding", "submitted-embedding-input", "legacy-embedding-model", "media-embedding-legacy", 1200, null, 1, "submitted", null, null],
    ] as const) {
      migrationJobs.run(
        run.id,
        job[0],
        job[1],
        job[2],
        job[3],
        job[4],
        job[5],
        job[6],
        job[7],
        10,
        20,
        job[8],
        job[9],
        job[10],
        job[11],
        job[12],
        job[13],
      );
    }
    legacy.close(true);

    const db = await getDb();
    const row = await db
      .prepare("SELECT name, has_left_early_access FROM apps WHERE appid = ?")
      .bind(11)
      .first<{ name: string; has_left_early_access: number | null }>();
    const ledger = await db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .bind(MIGRATION_TABLE)
      .first<{ name: string }>();
    const journal = await db
      .prepare("SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at")
      .all<{ hash: string; created_at: number }>();
    expect(row).toEqual({ name: "Adopted Row", has_left_early_access: null });
    const mediaSource = await db
      .prepare(
        "SELECT title, normalized_content_hash, cleanup_version, processing_content, processing_input_identity FROM media_sources WHERE appid = ?"
      )
      .bind(11)
      .first<{
        title: string;
        normalized_content_hash: string | null;
        cleanup_version: string | null;
        processing_content: string | null;
        processing_input_identity: string | null;
      }>();
    expect(mediaSource).toEqual({
      title: "Adopted Review",
      normalized_content_hash: null,
      cleanup_version: null,
      processing_content: null,
      processing_input_identity: null,
    });
    const mediaRun = await db
      .prepare("SELECT id FROM media_discovery_runs WHERE identity_key = ?")
      .bind("adopted-media-run")
      .first<{ id: number }>();
    if (!mediaRun) throw new Error("adopted media discovery run was not preserved");
    await db
      .prepare("INSERT INTO media_processing_authorizations (run_id, status) VALUES (?, 'queued')")
      .bind(mediaRun.id)
      .run();
    const authorization = await db
      .prepare("SELECT billing_confirmation FROM media_processing_authorizations WHERE run_id = ?")
      .bind(mediaRun.id)
      .first<{ billing_confirmation: string | null }>();
    expect(authorization).toEqual({ billing_confirmation: null });
    const processingJob = await db
      .prepare(
        "SELECT stage, reserved_microusd, charged_microusd, reservation_active, status, output_json FROM media_processing_jobs WHERE request_key = ?",
      )
      .bind("adopted-processing-job")
      .first<{
        stage: string;
        reserved_microusd: number;
        charged_microusd: number;
        reservation_active: number;
        status: string;
        output_json: string | null;
      }>();
    expect(processingJob).toEqual({
      stage: "explanation",
      reserved_microusd: 500,
      charged_microusd: 450,
      reservation_active: 0,
      status: "succeeded",
      output_json: null,
    });
    const retiredJobs = await db
      .prepare(
        "SELECT request_key, stage, config_version, reserved_microusd, charged_microusd, reservation_active, status, error, completed_at FROM media_processing_jobs WHERE request_key IN (?, ?, ?) ORDER BY request_key",
      )
      .bind(
        "legacy-embedding-reservation",
        "legacy-explanation-reservation",
        "legacy-synthesis-v4-reservation",
      )
      .all<{
        request_key: string;
        stage: string;
        config_version: string;
        reserved_microusd: number;
        charged_microusd: number | null;
        reservation_active: number;
        status: string;
        error: string | null;
        completed_at: string | null;
      }>();
    expect(retiredJobs.results).toHaveLength(3);
    expect(retiredJobs.results).toEqual([
      {
        request_key: "legacy-embedding-reservation",
        stage: "embedding",
        config_version: "media-embedding-legacy",
        reserved_microusd: 600,
        charged_microusd: null,
        reservation_active: 0,
        status: "stale",
        error: "obsolete reservation retired by migration",
        completed_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
      },
      {
        request_key: "legacy-explanation-reservation",
        stage: "explanation",
        config_version: "media-explanation-legacy",
        reserved_microusd: 700,
        charged_microusd: null,
        reservation_active: 0,
        status: "stale",
        error: "obsolete reservation retired by migration",
        completed_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
      },
      {
        request_key: "legacy-synthesis-v4-reservation",
        stage: "synthesis",
        config_version: "media-synthesis-2026-09-13-v4",
        reserved_microusd: 800,
        charged_microusd: 123,
        reservation_active: 0,
        status: "stale",
        error: "obsolete reservation retired by migration",
        completed_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
      },
    ]);
    const invalidAggregateReservation = await db
      .prepare("SELECT status, reservation_active, error FROM media_processing_jobs WHERE request_key = ?")
      .bind("invalid-current-aggregate-embedding-reservation")
      .first<{ status: string; reservation_active: number; error: string | null }>();
    expect(invalidAggregateReservation).toEqual({
      status: "stale",
      reservation_active: 0,
      error: "obsolete reservation retired by migration",
    });
    const unaffectedJobs = await db
      .prepare(
        "SELECT request_key, stage, model, config_version, reserved_microusd, charged_microusd, reservation_active, status, error, completed_at FROM media_processing_jobs WHERE request_key IN (?, ?, ?, ?) ORDER BY request_key",
      )
      .bind(
        "embedding:11:gameplay:current-overview-input:current-embedding-input",
        "current-extraction-reservation",
        "current-synthesis-reservation",
        "submitted-legacy-embedding",
      )
      .all<{
        request_key: string;
        stage: string;
        model: string;
        config_version: string;
        reserved_microusd: number;
        charged_microusd: number | null;
        reservation_active: number;
        status: string;
        error: string | null;
        completed_at: string | null;
      }>();
    expect(unaffectedJobs.results).toEqual([
      {
        request_key: "current-extraction-reservation",
        stage: "extraction",
        model: "gemini-3.1-flash-lite",
        config_version: "media-extraction-2026-09-13-v3",
        reserved_microusd: 1000,
        charged_microusd: null,
        reservation_active: 1,
        status: "reserved",
        error: null,
        completed_at: null,
      },
      {
        request_key: "current-synthesis-reservation",
        stage: "synthesis",
        model: "gemini-3.1-flash-lite",
        config_version: "media-synthesis-2026-09-13-v5",
        reserved_microusd: 1100,
        charged_microusd: null,
        reservation_active: 1,
        status: "reserved",
        error: null,
        completed_at: null,
      },
      {
        request_key: "embedding:11:gameplay:current-overview-input:current-embedding-input",
        stage: "embedding",
        model: "gemini-embedding-2",
        config_version: "media-embedding-2026-09-13-v1",
        reserved_microusd: 900,
        charged_microusd: null,
        reservation_active: 1,
        status: "reserved",
        error: null,
        completed_at: null,
      },
      {
        request_key: "submitted-legacy-embedding",
        stage: "embedding",
        model: "legacy-embedding-model",
        config_version: "media-embedding-legacy",
        reserved_microusd: 1200,
        charged_microusd: null,
        reservation_active: 1,
        status: "submitted",
        error: null,
        completed_at: null,
      },
    ]);
    const budgetState = await db
      .prepare(
        "SELECT COALESCE(SUM(CASE WHEN reservation_active = 1 THEN reserved_microusd ELSE 0 END), 0) AS outstanding, COALESCE(SUM(CASE WHEN reservation_active = 0 THEN COALESCE(charged_microusd, 0) ELSE 0 END), 0) AS charged, COALESCE(SUM(CASE WHEN reservation_active = 1 THEN reserved_microusd ELSE COALESCE(charged_microusd, 0) END), 0) AS total, COALESCE(SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END), 0) AS pending FROM media_processing_jobs",
      )
      .first<{ outstanding: number; charged: number; total: number; pending: number }>();
    expect(budgetState).toEqual({ outstanding: 4200, charged: 573, total: 4773, pending: 3 });
    expect(ledger).toBeNull();
    expect(journal.results).toHaveLength(migrationNames.length);
    expect(await db.prepare("SELECT 1 FROM app_release_events LIMIT 1").first()).toBeNull();
  });

  test("rejects a gapped legacy ledger and rolls back adoption", async () => {
    const databasePath = process.env.DATABASE_PATH;
    if (!databasePath) throw new Error("DATABASE_PATH is required for this test");
    mkdirSync(dirname(databasePath), { recursive: true });
    const legacy = new Database(databasePath);
    legacy.exec(
      "CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
    );
    legacy.exec(readFileSync(join(migrationDirectory, migrationNames[0]), "utf8"));
    legacy.query("INSERT INTO schema_migrations (name) VALUES (?)").run(migrationNames[0]);
    legacy.query("INSERT INTO schema_migrations (name) VALUES (?)").run(migrationNames[2]);
    legacy.query("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)").run(12, "Atomic Row", "atomic-row");
    legacy.close(true);

    const invalid = new Database(databasePath);
    try {
      expect(() => applyMigrations(invalid)).toThrow("unknown or gapped migration ledger");
    } finally {
      invalid.close(true);
    }

    const unchanged = new Database(databasePath);
    try {
      const rows = unchanged
        .query<{ name: string }, []>("SELECT name FROM schema_migrations ORDER BY rowid")
        .all();
      const journal = unchanged
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'"
        )
        .get();
      expect(rows.map((row) => row.name)).toEqual([migrationNames[0], migrationNames[2]]);
      expect(unchanged.query("SELECT name FROM apps WHERE appid = 12").get()).toEqual({ name: "Atomic Row" });
      expect(journal).toBeNull();
    } finally {
      unchanged.close(true);
    }
  });


  test("rolls back an unapplied migration failure atomically", () => {
    const failureMigrationDirectory = join(temporaryDirectory, "failing-migrations");
    const failureMetaDirectory = join(failureMigrationDirectory, "meta");
    mkdirSync(failureMetaDirectory, { recursive: true });
    for (const migrationName of migrationNames) {
      copyFileSync(
        join(migrationDirectory, migrationName),
        join(failureMigrationDirectory, migrationName),
      );
    }

    const journal = JSON.parse(
      readFileSync(join(migrationDirectory, "meta", "_journal.json"), "utf8"),
    ) as {
      version: string;
      dialect: string;
      entries: {
        idx: number;
        version: string;
        when: number;
        tag: string;
        breakpoints: boolean;
      }[];
    };
    const lastEntry = journal.entries[journal.entries.length - 1];
    if (!lastEntry) throw new Error("Migration journal is empty");
    const failureTag = "0010_atomicity_failure";
    journal.entries.push({
      idx: journal.entries.length,
      version: lastEntry.version,
      when: lastEntry.when + 1,
      tag: failureTag,
      breakpoints: true,
    });
    writeFileSync(
      join(failureMetaDirectory, "_journal.json"),
      JSON.stringify(journal, null, 2),
    );
    writeFileSync(
      join(failureMigrationDirectory, failureTag + ".sql"),
      [
        "CREATE TABLE migration_atomicity_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL);",
        "--> statement-breakpoint",
        "INSERT INTO migration_atomicity_probe (id, value) VALUES (1, 'written');",
        "--> statement-breakpoint",
        "INSERT INTO missing_atomicity_table (id) VALUES (1);",
      ].join("\n"),
    );

    const databasePath = join(temporaryDirectory, "migration-failure.sqlite");
    const database = new Database(databasePath);
    try {
      database.exec("PRAGMA foreign_keys = ON");
      applyMigrations(database, migrationDirectory);
      database
        .query("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)")
        .run(70, "Atomicity Sentinel", "atomicity-sentinel");
      database
        .query("INSERT INTO checkpoints (key, value, cursor) VALUES (?, ?, ?)")
        .run("atomicity-sentinel", "kept", 17);
      const historyBefore = database
        .query("SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at")
        .all();

      expect(() => applyMigrations(database, failureMigrationDirectory)).toThrow();

      expect(
        database
          .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get("migration_atomicity_probe"),
      ).toBeNull();
      expect(database.query("SELECT name FROM apps WHERE appid = 70").get()).toEqual({
        name: "Atomicity Sentinel",
      });
      expect(
        database.query("SELECT value, cursor FROM checkpoints WHERE key = ?").get("atomicity-sentinel"),
      ).toEqual({ value: "kept", cursor: 17 });
      expect(
        database
          .query("SELECT hash, created_at FROM __drizzle_migrations ORDER BY created_at")
          .all(),
      ).toEqual(historyBefore);
    } finally {
      database.close(true);
    }
  });

  test("sets the required SQLite pragmas", async () => {
    const db = await getDb();
    const journalMode = await db.prepare("PRAGMA journal_mode").first<{ journal_mode: string }>();
    const synchronous = await db.prepare("PRAGMA synchronous").first<{ synchronous: number }>();
    const foreignKeys = await db.prepare("PRAGMA foreign_keys").first<{ foreign_keys: number }>();
    const busyTimeout = await db.prepare("PRAGMA busy_timeout").first<{ timeout: number }>();

    expect(journalMode?.journal_mode.toLowerCase()).toBe("wal");
    expect(synchronous?.synchronous).toBe(1);
    expect(foreignKeys?.foreign_keys).toBe(1);
    expect(busyTimeout?.timeout).toBe(5000);
  });

  test("writes a readable consistent daily snapshot", async () => {
    const db = await getDb();
    await db
      .prepare("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)")
      .bind(20, "Snapshot Test", "snapshot-test")
      .run();
    const snapshotPath = join(temporaryDirectory, "snapshots", "snapshot.sqlite");
    const writtenPath = await createDailySnapshot(db, snapshotPath, "2026-09-05");
    const snapshot = new Database(writtenPath, { readonly: true });
    const row = snapshot.prepare("SELECT name FROM apps WHERE appid = ?").get(20) as { name: string } | null;

    expect(row).toEqual({ name: "Snapshot Test" });
    snapshot.close(true);
  });

  test("waits for an open write transaction instead of copying its uncommitted rows", async () => {
    const db = await getDb();
    let insideTransaction!: () => void;
    const entered = new Promise<void>((resolve) => { insideTransaction = resolve; });
    let finishTransaction!: () => void;
    const finish = new Promise<void>((resolve) => { finishTransaction = resolve; });
    const rolledBack = db.writeTransaction!(async () => {
      await db.prepare("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)")
        .bind(22, "Uncommitted", "uncommitted").run();
      insideTransaction();
      await finish;
      throw new Error("abandon transaction");
    }).catch(() => undefined);
    await entered;

    const snapshotPath = join(temporaryDirectory, "snapshots", "during-transaction.sqlite");
    const written = createDailySnapshot(db, snapshotPath, "2026-09-05");
    finishTransaction();
    await rolledBack;
    const snapshot = new Database(await written, { readonly: true });
    try {
      expect(snapshot.prepare("SELECT appid FROM apps WHERE appid = ?").get(22)).toBeNull();
    } finally {
      snapshot.close(true);
    }
  });

  test("publishes committed WAL data before pruning managed daily snapshots", async () => {
    const db = await getDb();
    await db.exec("PRAGMA wal_autocheckpoint = 0");
    await db.prepare("INSERT INTO apps (appid, name, slug) VALUES (?, ?, ?)")
      .bind(21, "Committed WAL", "committed-wal").run();
    expect(statSync(process.env.DATABASE_PATH! + "-wal").size).toBeGreaterThan(0);
    const directory = process.env.DATABASE_SNAPSHOT_DIR!;
    mkdirSync(directory);
    for (let day = 1; day <= 30; day++) {
      writeFileSync(join(directory, `vaporstats-2025-01-${String(day).padStart(2, "0")}.sqlite`), "old snapshot");
    }
    const writtenPath = await createDailySnapshot(db, "2025-01-31");
    expect(writtenPath).toBe(join(directory, "vaporstats-2025-01-31.sqlite.zst"));
    expect(existsSync(writtenPath + "-wal")).toBe(false);
    expect(existsSync(writtenPath + "-shm")).toBe(false);
    const snapshot = openCompressedSnapshot(writtenPath);
    try {
      expect(snapshot.prepare("SELECT name FROM apps WHERE appid = ?").get(21)).toEqual({ name: "Committed WAL" });
      expect(snapshot.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    } finally {
      snapshot.close(true);
    }
    expect(existsSync(join(directory, "vaporstats-2025-01-02.sqlite"))).toBe(false);
    expect(existsSync(process.env.DATABASE_PATH!)).toBe(true);
    expect(readdirSync(directory).every((name) => /^vaporstats-\d{4}-\d{2}-\d{2}\.sqlite(\.zst)?$/.test(name))).toBe(true);
  });

  test("a snapshot that does not restore to the original is not published", async () => {
    const db = await getDb();
    const output = await createDailySnapshot(db, "2025-01-31");
    const previous = readFileSync(output);
    const inventory = readdirSync(dirname(output)).sort();
    const spawn = Bun.spawn;
    const hook = spyOn(Bun, "spawn").mockImplementationOnce(((command: string[], options: object) => {
      const script = command[2]!;
      const damaged = script.replace("restored.update(chunk)", "restored.update(chunk.subarray(1))");
      expect(damaged).not.toBe(script);
      return spawn([command[0]!, command[1]!, damaged, ...command.slice(3)], options);
    }) as unknown as typeof spawn);
    try {
      await expect(createDailySnapshot(db, "2025-01-31")).rejects.toThrow("does not restore");
    } finally {
      hook.mockRestore();
    }
    expect(readFileSync(output)).toEqual(previous);
    expect(readdirSync(dirname(output)).sort()).toEqual(inventory);
  });

  test("a closed source preserves the previous good snapshot and does not prune", async () => {
    const db = await getDb();
    const output = await createDailySnapshot(db, "2025-01-31");
    const previous = readFileSync(output);
    const directory = process.env.DATABASE_SNAPSHOT_DIR!;
    const old = join(directory, "vaporstats-2025-01-02.sqlite");
    for (let day = 1; day <= 30; day++) {
      writeFileSync(join(directory, `vaporstats-2025-01-${String(day).padStart(2, "0")}.sqlite`), "must survive failure");
    }
    const inventory = readdirSync(directory).sort();
    await closeDb();
    await expect(createDailySnapshot(db, "2025-01-31")).rejects.toThrow();
    expect(readFileSync(output)).toEqual(previous);
    expect(readFileSync(old, "utf8")).toBe("must survive failure");
    expect(readdirSync(directory).sort()).toEqual(inventory);
  });

  test("failed atomic publication removes its temporary file without pruning", async () => {
    const db = await getDb();
    const previousPath = await createDailySnapshot(db, "2025-01-30");
    const previous = readFileSync(previousPath);
    const directory = process.env.DATABASE_SNAPSHOT_DIR!;
    const old = join(directory, "vaporstats-2025-01-02.sqlite");
    for (let day = 1; day <= 29; day++) {
      writeFileSync(join(directory, `vaporstats-2025-01-${String(day).padStart(2, "0")}.sqlite`), "must survive publication failure");
    }
    const inventory = readdirSync(directory).sort();
    const rename = spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("simulated publication failure");
    });
    try {
      await expect(createDailySnapshot(db, "2025-01-31")).rejects.toThrow("simulated publication failure");
    } finally {
      rename.mockRestore();
    }
    expect(readFileSync(previousPath)).toEqual(previous);
    expect(readFileSync(old, "utf8")).toBe("must survive publication failure");
    expect(readdirSync(directory).sort()).toEqual(inventory);
    // The queue still accepts requests after a publication failure.
    await createDailySnapshot(db, "2025-02-01");
  });

  function interceptSnapshotWorker(before: () => void, after?: () => void) {
    const spawn = Bun.spawn;
    const intercept = (...args: Parameters<typeof spawn>) => {
      before();
      const child = spawn(...args);
      if (after) {
        const exited = child.exited.then((code) => {
          after();
          return code;
        });
        Object.defineProperty(child, "exited", { value: exited });
      }
      return child;
    };
    return spyOn(Bun, "spawn").mockImplementationOnce(intercept as typeof spawn);
  }

  for (const change of ["symlink", "file", "parent", "during backup"] as const) {
    test(`rejects source replacement (${change}) while the live connection still reads its original data`, async () => {
      const configured = process.env.DATABASE_PATH!;
      const live = change === "symlink" ? join(temporaryDirectory, "live.sqlite") : configured;
      if (change === "symlink") {
        mkdirSync(dirname(configured));
        symlinkSync(live, configured);
      }
      const db = await getDb();
      await db.exec("CREATE TABLE source_marker (value TEXT); INSERT INTO source_marker VALUES ('live')");
      const directory = process.env.DATABASE_SNAPSHOT_DIR!;
      const output = await createDailySnapshot(db, "2025-01-31");
      const previous = readFileSync(output);
      const old = join(directory, "vaporstats-2025-01-02.sqlite");
      for (let day = 1; day <= 30; day++) {
        writeFileSync(join(directory, `vaporstats-2025-01-${String(day).padStart(2, "0")}.sqlite`), "old recovery point");
      }
      const inventory = readdirSync(directory).sort();

      function replaceSource(): void {
        if (change === "symlink") {
          unlinkSync(configured);
          symlinkSync(join(temporaryDirectory, "replacement.sqlite"), configured);
        } else if (change === "parent") {
          renameSync(dirname(configured), join(temporaryDirectory, "moved-source"));
          mkdirSync(dirname(configured));
        } else {
          renameSync(configured, join(temporaryDirectory, "moved-source.sqlite"));
        }
        const replacement = new Database(configured);
        replacement.exec("CREATE TABLE source_marker (value TEXT); INSERT INTO source_marker VALUES ('replacement')");
        replacement.close();
      }

      if (change === "during backup") {
        const hook = interceptSnapshotWorker(() => {}, replaceSource);
        try {
          await expect(createDailySnapshot(db, "2025-01-31")).rejects.toThrow("source database changed");
        } finally {
          hook.mockRestore();
        }
      } else {
        replaceSource();
        await expect(createDailySnapshot(db, "2025-01-31")).rejects.toThrow("source database changed");
      }
      expect(await db.prepare("SELECT value FROM source_marker").first<{ value: string }>()).toEqual({ value: "live" });
      expect(readFileSync(output)).toEqual(previous);
      expect(readFileSync(old, "utf8")).toBe("old recovery point");
      expect(readdirSync(directory).sort()).toEqual(inventory);
    });
  }

  for (const change of ["parent", "staging directory", "staging file", "compressed staging file", "sidecar", "sidecar before backup", "staging directory before backup", "staging file before backup"] as const) {
    test(`preserves a substituted ${change} and cleans only the owned staging file`, async () => {
      const db = await getDb();
      const directory = process.env.DATABASE_SNAPSHOT_DIR!;
      const output = await createDailySnapshot(db, "2025-01-31");
      const previous = readFileSync(output);
      const movedParent = join(temporaryDirectory, "moved-parent");
      const movedStaging = join(directory, "moved-staging");
      let staging: string;
      let sentinel: string;
      const beforeBackup = change.endsWith("before backup");
      function substitute(): void {
        const name = basename(staging);
        const stagedFile = join(staging, "snapshot.sqlite");
        if (change === "parent") {
          renameSync(directory, movedParent);
          mkdirSync(staging, { recursive: true });
          sentinel = join(directory, name, "unrelated");
        } else if (change.startsWith("staging directory")) {
          renameSync(staging, movedStaging);
          mkdirSync(staging);
          sentinel = join(staging, "unrelated");
        } else if (change === "compressed staging file") {
          renameSync(stagedFile + ".zst", join(staging, "moved.sqlite.zst"));
          sentinel = stagedFile + ".zst";
        } else if (change.startsWith("staging file")) {
          renameSync(stagedFile, join(staging, "moved.sqlite"));
          sentinel = stagedFile;
        } else {
          sentinel = stagedFile + "-journal";
        }
        writeFileSync(sentinel, "unrelated contents");
      }
      const hook = interceptSnapshotWorker(() => {
        staging = join(directory, readdirSync(directory).find((name) => name.startsWith(".snapshot-tmp-"))!);
        if (beforeBackup) substitute();
      }, beforeBackup ? undefined : substitute);
      try {
        await expect(createDailySnapshot(db, "2025-01-31")).rejects.toThrow();
      } finally {
        hook.mockRestore();
      }
      expect(readFileSync(sentinel!, "utf8")).toBe("unrelated contents");
      const previousPath = change === "parent" ? join(movedParent, basename(output)) : output;
      expect(readFileSync(previousPath)).toEqual(previous);
      if (change === "parent") {
        const originalStaging = join(movedParent, basename(staging!));
        if (process.platform === "linux" && existsSync("/proc/self/fd")) expect(existsSync(originalStaging)).toBe(false);
      } else if (change.startsWith("staging directory")) {
        expect(existsSync(movedStaging)).toBe(false);
      } else {
        expect(readdirSync(staging!)).toEqual([basename(sentinel!)]);
      }
    });
  }

  test("custom destinations never prune neighboring managed files", async () => {
    const db = await getDb();
    const directory = process.env.DATABASE_SNAPSHOT_DIR!;
    mkdirSync(directory);
    for (let day = 1; day <= 31; day++) {
      writeFileSync(join(directory, `vaporstats-2025-01-${String(day).padStart(2, "0")}.sqlite`), "old snapshot");
    }
    const output = join(directory, "pre-deploy.sqlite");
    await createDailySnapshot(db, output, "2025-01-31");
    expect(readdirSync(directory)).toHaveLength(32);
    expect(readFileSync(join(directory, "vaporstats-2025-01-02.sqlite"), "utf8")).toBe("old snapshot");
    await expect(createDailySnapshot(db, process.env.DATABASE_PATH!)).rejects.toThrow("source database");
    expect(await db.prepare("PRAGMA integrity_check").first<{ integrity_check: string }>()).toEqual({ integrity_check: "ok" });
  });

  test("rejects symlinks, source aliases and destinations with SQLite sidecars", async () => {
    const db = await getDb();
    const source = process.env.DATABASE_PATH!;
    const target = join(temporaryDirectory, "existing.sqlite");
    writeFileSync(target, "previous snapshot");
    const symlink = join(temporaryDirectory, "alias.sqlite");
    symlinkSync(target, symlink);
    const dangling = join(temporaryDirectory, "dangling.sqlite");
    symlinkSync(join(temporaryDirectory, "missing.sqlite"), dangling);
    const hardlink = join(temporaryDirectory, "source-alias.sqlite");
    linkSync(source, hardlink);
    await expect(createDailySnapshot(db, symlink)).rejects.toThrow("regular file");
    await expect(createDailySnapshot(db, dangling)).rejects.toThrow("regular file");
    await expect(createDailySnapshot(db, hardlink)).rejects.toThrow("source database");
    await expect(createDailySnapshot(db, source + "-wal")).rejects.toThrow("source database");
    writeFileSync(target + "-wal", "pending WAL");
    await expect(createDailySnapshot(db, target)).rejects.toThrow("SQLite sidecars");
    expect(readFileSync(target, "utf8")).toBe("previous snapshot");
    expect(readFileSync(target + "-wal", "utf8")).toBe("pending WAL");
    expect(statSync(hardlink).ino).toBe(statSync(source).ino);
  });

  test("replaces the same-day snapshot atomically and preserves implicit row IDs", async () => {
    const db = await getDb();
    await db.exec("CREATE TABLE rowids (content TEXT)");
    await db.exec("INSERT INTO rowids (rowid, content) VALUES (500, 'before')");
    const output = await createDailySnapshot(db, "2025-01-31");
    // Read through this descriptor only after the replacement: an in-place rewrite would change it.
    const published = openSync(output, "r");
    try {
      await db.exec("UPDATE rowids SET content = 'after'");
      await createDailySnapshot(db, "2025-01-31");
      for (const [archive, content] of [[published, "before"], [output, "after"]] as const) {
        const snapshot = openCompressedSnapshot(archive);
        try {
          expect(snapshot.query("SELECT rowid, content FROM rowids").all()).toEqual([{ rowid: 500, content }]);
        } finally {
          snapshot.close(true);
        }
      }
    } finally {
      closeSync(published);
    }
  });

  test("serializes overlapping publications without deleting the newest published path", async () => {
    const db = await getDb();
    const paths = await Promise.all([
      createDailySnapshot(db, "2025-01-30"),
      createDailySnapshot(db, "2025-01-31"),
      createDailySnapshot(db, "2025-01-31"),
    ]);
    for (const path of new Set(paths)) {
      const snapshot = openCompressedSnapshot(path);
      try {
        expect(snapshot.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
      } finally {
        snapshot.close(true);
      }
    }
    expect(readdirSync(process.env.DATABASE_SNAPSHOT_DIR!).sort()).toEqual([
      "vaporstats-2025-01-30.sqlite.zst",
      "vaporstats-2025-01-31.sqlite.zst",
    ]);
  });

  test("weekly evidence migration preserves retained buckets, source links, and immutable score history", async () => {
    const weeklyMigration = migrationNames.indexOf("0017_flawless_speed.sql");
    if (weeklyMigration < 0) throw new Error("Weekly review migration is missing");
    const legacy = createLegacyDatabase(weeklyMigration);
    let retainedBuckets: StoredReviewBucket[];
    let retainedHistory: StoredScoreHistory[];
    let retainedState: StoredScoreState | null;
    try {
      legacy.query("INSERT INTO apps (appid, name, slug) VALUES (3214530, 'Retention fixture', 'retention-fixture')").run();
      legacy.query(
        `INSERT INTO review_sources (id, endpoint, request_filter, population, interpretation_version, identity_key)
         VALUES ('histogram', 'appreviewhistogram', 'none', 'filtered_reviews', 'steam-review-source-v1', 'histogram')`,
      ).run();
      legacy.query(
        `INSERT INTO review_buckets
         (appid, source_id, granularity, period_start, period_end, positive_count, negative_count, observed_at, provenance)
         VALUES (3214530, 'histogram', 'daily', '2026-09-26T00:00:00.000Z', '2026-09-27T00:00:00.000Z', 3, 0, '2026-09-29T10:45:00.003Z', 'kept-daily'),
                (3214530, 'histogram', 'monthly', '2026-08-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z', 250, 2, '2026-09-29T10:45:00.003Z', 'kept-monthly')`,
      ).run();
      legacy.query(
        `INSERT INTO player_score_history
         (appid, observed_at, score, formula_version, current_positive_count, current_total_count,
          historical_positive_count, historical_total_count, current_window_start, current_window_end,
          historical_window_start, historical_window_end, current_evidence_intervals, historical_evidence_intervals,
          current_source_id, current_evidence_observed_at, provenance)
         VALUES (3214530, '2026-09-29T10:45:00.003Z', 87.5, 'steam-player-v1', 3, 3, 0, 0,
          '2026-07-01T10:45:00.003Z', '2026-09-29T10:45:00.003Z',
          '2026-04-02T10:45:00.003Z', '2026-07-01T10:45:00.003Z', '[]', '[]',
          'histogram', '2026-09-29T10:45:00.003Z', '{"original":true}')`,
      ).run();
      legacy.query("INSERT INTO player_score_state (appid, latest_score_history_id) SELECT appid, id FROM player_score_history WHERE appid = 3214530").run();
      retainedBuckets = legacy.query<StoredReviewBucket, []>("SELECT * FROM review_buckets ORDER BY period_start, period_end").all();
      retainedHistory = legacy.query<StoredScoreHistory, []>("SELECT * FROM player_score_history ORDER BY id").all();
      retainedState = legacy.query<StoredScoreState, []>("SELECT * FROM player_score_state WHERE appid = 3214530").get();
    } finally {
      legacy.close(true);
    }

    const db = await getDb();
    expect(await getReviewBuckets(db, 3214530)).toEqual(retainedBuckets);
    expect(await getPlayerScoreHistory(db, 3214530)).toEqual(retainedHistory);
    expect(await db.prepare("SELECT * FROM player_score_state WHERE appid = 3214530").first<StoredScoreState>()).toEqual(retainedState);
    await db.prepare(
      `INSERT INTO review_buckets
       (appid, source_id, granularity, period_start, period_end, positive_count, negative_count, observed_at, provenance)
       VALUES (3214530, 'histogram', 'weekly', '2026-10-01T00:00:00.000Z', '2026-10-08T00:00:00.000Z', 7, 1, '2026-10-09T00:00:00.000Z', 'new-weekly')`,
    ).run();
    expect((await getReviewBuckets(db, 3214530)).find((bucket) => bucket.granularity === "weekly")).toMatchObject({
      positive_count: 7, negative_count: 1, source_id: "histogram",
      period_start: "2026-10-01T00:00:00.000Z", period_end: "2026-10-08T00:00:00.000Z",
    });
    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
    expect(await db.prepare("PRAGMA integrity_check").first<{ integrity_check: string }>()).toEqual({ integrity_check: "ok" });
    await expect(db.prepare("DELETE FROM review_sources WHERE id = 'histogram'").run()).rejects.toThrow();
  });

  test("formula cutover appends a supported score without rewriting its observation or evidence age", async () => {
    const db = await getDb();
    await addRetainedScore(db, 3214530, 3, 3, 87.5);
    const [original] = await getPlayerScoreHistory(db, 3214530);
    const now = new Date("2026-11-04T19:00:00.000Z");
    expect(await upgradeRetainedPlayerScores(db, { now })).toEqual({ inspected: 1, upgraded: 1, skipped: 0, pending: 0 });
    const history = await getPlayerScoreHistory(db, 3214530);
    expect(history[0]).toEqual(original);
    expect(history[1]).toMatchObject({
      score: 100,
      formula_version: "steam-player-v2",
      observed_at: "2026-11-04T19:00:00.000Z",
      current_evidence_observed_at: "2026-09-29T10:45:00.003Z",
      current_positive_count: 3,
      current_total_count: 3,
      current_window_start: "2026-07-01T10:45:00.003Z",
      current_window_end: "2026-09-29T10:45:00.003Z",
    });
    expect(JSON.parse(history[1].provenance).recalculation).toEqual({
      previous_observation_id: original.id,
      previous_formula_version: "steam-player-v1",
      calculated_at: "2026-11-04T19:00:00.000Z",
    });
    expect(await db.prepare("SELECT latest_score_history_id AS id FROM player_score_state WHERE appid = 3214530").first<{ id: number }>()).toEqual({ id: history[1].id });
    expect(await upgradeRetainedPlayerScores(db, { now })).toEqual({ inspected: 0, upgraded: 0, skipped: 0, pending: 0 });
    expect(await getPlayerScoreHistory(db, 3214530)).toEqual(history);
  });

  test("formula cutover resumes bounded work and never downgrades an unknown newer formula", async () => {
    const db = await getDb();
    await addRetainedScore(db, 1, 1, 1, 75);
    await addRetainedScore(db, 2, 0, 1, 25);
    await addRetainedScore(db, 3, 1, 2, 50, "steam-player-v3");
    const newer = await getPlayerScoreHistory(db, 3);
    const now = new Date("2026-11-04T19:00:00.000Z");
    expect(await upgradeRetainedPlayerScores(db, { now, limit: 1 })).toEqual({ inspected: 1, upgraded: 1, skipped: 0, pending: 1 });
    expect((await getPlayerScoreHistory(db, 1)).at(-1)?.score).toBe(100);
    expect((await getPlayerScoreHistory(db, 2)).at(-1)?.score).toBe(25);
    expect(await upgradeRetainedPlayerScores(db, { now, limit: 1 })).toEqual({ inspected: 1, upgraded: 1, skipped: 0, pending: 0 });
    expect((await getPlayerScoreHistory(db, 2)).at(-1)?.score).toBe(0);
    expect(await getPlayerScoreHistory(db, 3)).toEqual(newer);
  });

  test("unsupported retained inputs preserve the last score instead of publishing a replacement", async () => {
    const db = await getDb();
    await addRetainedScore(db, 1, 3, 3, 87.5);
    await db.prepare("UPDATE player_score_history SET current_evidence_intervals = 'not-json' WHERE appid = 1").run();
    const before = await getPlayerScoreHistory(db, 1);
    expect(await upgradeRetainedPlayerScores(db, { now: new Date("2026-11-04T19:00:00.000Z") })).toEqual({
      inspected: 1, upgraded: 0, skipped: 1, pending: 1,
    });
    expect(await getPlayerScoreHistory(db, 1)).toEqual(before);
    expect(await db.prepare("SELECT latest_score_history_id AS id FROM player_score_state WHERE appid = 1").first<{ id: number }>()).toEqual({ id: before[0].id });
  });
});
