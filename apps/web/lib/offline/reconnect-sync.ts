import { Trade } from "@stock-journal/shared";
import { api } from "../api-client";
import { findMatchingServerTrade } from "./match-trade";
import { listQueuedTrades, removeQueuedTrade } from "./offline-queue";

export interface SyncResult {
  synced: number;
  skippedAsDuplicate: number;
  failed: number;
}

/**
 * Called on the browser's 'online' event (see register-sw.ts). For each
 * trade queued while offline:
 *  1. Fetch the user's recent server-side trades covering that queued
 *     trade's date.
 *  2. Check for a match via findMatchingServerTrade (the client-side
 *     twin of Phase 2's conflict-resolution rule — see that file's doc
 *     for why it's duplicated rather than imported) — if the SAME trade
 *     already exists (e.g. synced from a broker, or entered on another
 *     device, while this one was offline), skip it rather than creating
 *     a duplicate.
 *  3. Otherwise POST it, using the queued item's own clientId as the
 *     Idempotency-Key — so if this sync run is interrupted and retried,
 *     the same queued item never creates two server-side trades even
 *     before step 2's matching would catch it.
 * Successfully processed items (synced OR skipped-as-duplicate) are
 * removed from the queue; failed ones stay queued for the next
 * 'online' event.
 */
export async function syncOfflineQueue(): Promise<SyncResult> {
  const queued = await listQueuedTrades();
  const result: SyncResult = { synced: 0, skippedAsDuplicate: 0, failed: 0 };
  if (queued.length === 0) return result;

  // One bounding fetch covering every queued trade's date, rather than
  // a separate request per item.
  const dates = queued.map((q) => new Date(q.input.tradedAt).getTime());
  const params = new URLSearchParams({
    dateFrom: new Date(Math.min(...dates) - 86_400_000).toISOString(),
    dateTo: new Date(Math.max(...dates) + 86_400_000).toISOString(),
    limit: "100",
  });

  let serverTrades: Trade[];
  try {
    const page = await api.trades.list(params);
    serverTrades = page.data;
  } catch {
    // Can't reach the server yet (a false-positive 'online' event, or a
    // brief reconnect blip) — leave the whole queue for the next try.
    result.failed = queued.length;
    return result;
  }

  for (const item of queued) {
    const match = findMatchingServerTrade(item.input, serverTrades);
    if (match) {
      await removeQueuedTrade(item.clientId);
      result.skippedAsDuplicate += 1;
      continue;
    }

    try {
      const created = await api.trades.create(item.input, item.clientId);
      // Read again at the top of the NEXT loop iteration's
      // findMatchingServerTrade call — without this, two identical
      // trades queued offline in the same batch would both get created
      // instead of the second recognizing the first as a duplicate.
      serverTrades = [...serverTrades, created];
      await removeQueuedTrade(item.clientId);
      result.synced += 1;
    } catch {
      result.failed += 1; // stays queued, retried on the next 'online' event
    }
  }

  return result;
}
