import { createFileRoute } from "@tanstack/react-router";
import { CACHE_POLICIES } from "../lib/cache";
import type { AppDatabase } from "../lib/db";
import { getDb } from "../lib/db-access";
import { getReviewCollectionStatus } from "../lib/review-collection-status";

const HEADERS = { "Cache-Control": CACHE_POLICIES.noStore };

/** Answers 200 for a stale collection too: the status was read. Only a failed read is an error. */
export async function handleReviewCollectionStatusRequest(explicitDb?: AppDatabase, now?: Date): Promise<Response> {
  try {
    return Response.json(await getReviewCollectionStatus(await getDb(explicitDb), now), { headers: HEADERS });
  } catch (error) {
    console.error("Review collection status failure:", error);
    return Response.json({ status: "error", message: "Review collection status unavailable" }, { status: 500, headers: HEADERS });
  }
}

export const Route = createFileRoute("/api/status/review-collection")({
  server: { handlers: { GET: async () => handleReviewCollectionStatusRequest() } },
});
