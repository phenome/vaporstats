import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { AppDatabase } from "../src/lib/db";
import { openSqliteAppDatabase } from "../src/lib/db";
import { handleReviewCollectionStatusRequest } from "../src/routes/api.status.review-collection";

const NOW = new Date("2026-09-10T12:00:00.000Z");
const RECENT = "2026-09-09T12:00:00.000Z";
const EXPIRED = "2026-09-09T11:59:59.999Z";

describe("review collection status", () => {
  let db: ReturnType<typeof openSqliteAppDatabase>;
  let native: Database;

  beforeEach(() => {
    db = openSqliteAppDatabase(":memory:");
    native = db.native;
    native.exec(`
      INSERT INTO review_sources (id, endpoint, request_filter, population, interpretation_version, identity_key) VALUES
        ('summary', 'appreviews', 'filter=all', 'all', 'test', 'summary'),
        ('histogram', 'appreviewhistogram', 'none', 'all_reviews', 'test', 'histogram');
    `);
  });
  afterEach(() => db.close());

  function collectSummary(appid: number, at: string, reviews = 50): void {
    native.query("INSERT OR IGNORE INTO apps (appid, name, slug) VALUES (?, 'Game', 'game-' || ?)").run(appid, appid);
    native.query(`INSERT INTO review_summary_snapshots
      (appid, source_id, observed_at, lifetime_positive_count, lifetime_total_count) VALUES (?, 'summary', ?, 9, ?)`).run(appid, at, reviews);
  }
  function collectHistogram(appid: number, at: string): void {
    native.query(`INSERT INTO review_buckets
      (appid, source_id, granularity, period_start, period_end, positive_count, negative_count, observed_at, provenance)
      VALUES (?, 'histogram', 'daily', '2026-09-08T00:00:00.000Z', '2026-09-09T00:00:00.000Z', 1, 0, ?, 'steam.appreviewhistogram')`).run(appid, at);
  }
  async function status() {
    const response = await handleReviewCollectionStatusRequest(db, NOW);
    expect(response.headers.get("cache-control")).toContain("no-store");
    return { code: response.status, body: await response.json() };
  }

  test("reports collection while both sources store evidence", async () => {
    for (const appid of [1, 2, 3, 4, 5]) collectSummary(appid, RECENT);
    collectHistogram(1, RECENT);
    expect(await status()).toEqual({ code: 200, body: {
      status: "collecting",
      window_hours: 24,
      summary: { last_collected_at: RECENT, stale: false },
      histogram: { games_assessed: 5, games_due: 5, games_collected: 1, stale: false },
    } });
  });

  test("reports stopped histograms while totals continue", async () => {
    for (const appid of [1, 2, 3, 4, 5]) {
      collectSummary(appid, RECENT);
      collectHistogram(appid, EXPIRED);
    }
    expect((await status()).body).toMatchObject({
      status: "stale",
      summary: { stale: false },
      histogram: { games_due: 5, games_collected: 0, stale: true },
    });
  });

  test("does not report histograms that too few games needed", async () => {
    for (const appid of [1, 2, 3, 4]) collectSummary(appid, RECENT);
    for (let appid = 5; appid <= 500; appid++) collectSummary(appid, RECENT, 49);
    collectSummary(501, EXPIRED);
    expect((await status()).body).toMatchObject({
      status: "collecting",
      histogram: { games_assessed: 500, games_due: 4, games_collected: 0, stale: false },
    });
  });

  test("reports one game that holds back the queue without a histogram", async () => {
    collectSummary(1, RECENT);
    for (let appid = 2; appid <= 499; appid++) collectSummary(appid, RECENT, 49);
    expect((await status()).body).toMatchObject({
      status: "stale",
      histogram: { games_assessed: 499, games_due: 1, games_collected: 0, stale: true },
    });
  });

  test("reports stopped totals with the last time, or none", async () => {
    expect((await status()).body).toMatchObject({ status: "stale", summary: { last_collected_at: null, stale: true } });
    collectSummary(1, EXPIRED);
    expect((await status()).body).toMatchObject({
      status: "stale",
      summary: { last_collected_at: EXPIRED, stale: true },
      histogram: { games_due: 0, stale: false },
    });
  });

  test("a failed read is an error, not a stale collection", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const failing = { prepare() { throw new Error("database unavailable"); } } as unknown as AppDatabase;
      const response = await handleReviewCollectionStatusRequest(failing, NOW);
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ status: "error", message: "Review collection status unavailable" });
    } finally {
      logged.mockRestore();
    }
  });
});
