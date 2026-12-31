import type { AppDatabase } from "./db";
import { RECEPTION_SCORE_MINIMUM_REVIEWS } from "./reception-store";

/** Collection runs every 15 minutes, so a day without one success is not a passing Steam error. */
const REVIEW_COLLECTION_WINDOW_HOURS = 24;
/** One game can fail or have no recent reviews; this many without a single histogram cannot. */
const HISTOGRAM_STALE_MINIMUM_GAMES = 5;
/** Bounds the buckets read per game. A fresh histogram carries buckets this recent unless the game is quiet. */
const HISTOGRAM_LOOKBACK_DAYS = 14;

const HOUR_MS = 60 * 60 * 1000;

export interface ReviewCollectionStatus {
  status: "collecting" | "stale";
  window_hours: number;
  summary: { last_collected_at: string | null; stale: boolean };
  /** Games assessed in the window with enough reviews to need a histogram, and those that stored one. */
  histogram: { games_due: number; games_collected: number; stale: boolean };
}

/**
 * Reports whether each Steam review source still produces stored evidence. The
 * sources fail independently: totals can keep arriving while histograms do not.
 * Every pass requests totals, so their age is enough. Histograms are requested
 * only for games with enough reviews, so none is a fault only when some were due.
 */
export async function getReviewCollectionStatus(
  db: AppDatabase,
  now: Date = new Date(),
): Promise<ReviewCollectionStatus> {
  const windowStart = new Date(now.getTime() - REVIEW_COLLECTION_WINDOW_HOURS * HOUR_MS).toISOString();
  const lookbackStart = new Date(now.getTime() - HISTOGRAM_LOOKBACK_DAYS * 24 * HOUR_MS).toISOString();
  const summary = await db.prepare(
    `SELECT MAX((SELECT MAX(r.observed_at) FROM review_summary_snapshots r WHERE r.source_id = s.id)) AS at
     FROM review_sources s
     WHERE s.endpoint = 'appreviews'`,
  ).first<{ at: string | null }>();
  const histogram = await db.prepare(
    `SELECT COUNT(*) AS due, COALESCE(SUM(collected), 0) AS collected
     FROM (
       SELECT EXISTS (
         SELECT 1 FROM review_buckets b
         WHERE b.appid = r.appid AND b.period_start >= ? AND b.observed_at >= ?
       ) AS collected
       FROM review_summary_snapshots r
       WHERE r.source_id IN (SELECT id FROM review_sources WHERE endpoint = 'appreviews')
         AND r.observed_at >= ? AND r.lifetime_total_count >= ?
       GROUP BY r.appid
     )`,
  ).bind(lookbackStart, windowStart, windowStart, RECEPTION_SCORE_MINIMUM_REVIEWS)
    .first<{ due: number; collected: number }>();
  if (!summary || !histogram) throw new Error("Review collection status query returned no row");

  const summaryStale = summary.at === null || summary.at < windowStart;
  const histogramStale = histogram.due >= HISTOGRAM_STALE_MINIMUM_GAMES && histogram.collected === 0;
  return {
    status: summaryStale || histogramStale ? "stale" : "collecting",
    window_hours: REVIEW_COLLECTION_WINDOW_HOURS,
    summary: { last_collected_at: summary.at, stale: summaryStale },
    histogram: { games_due: histogram.due, games_collected: histogram.collected, stale: histogramStale },
  };
}
