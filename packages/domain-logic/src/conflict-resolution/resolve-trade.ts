import { Trade, TradeSegment, TradeSide } from "@stock-journal/shared";

export interface IncomingBrokerTrade {
  externalTradeId: string;
  symbol: string;
  segment: TradeSegment;
  side: TradeSide;
  quantity: number;
  price: number;
  tradedAt: string;
}

export type ExistingTradeForMatch = Pick<
  Trade,
  "id" | "symbol" | "segment" | "side" | "quantity" | "price" | "tradedAt" | "source" | "externalTradeId"
>;

export type ConflictResolution =
  | { action: "SKIP_ALREADY_SYNCED"; existingTradeId: string }
  | { action: "CLAIM_MANUAL_TRADE"; existingTradeId: string }
  | { action: "INSERT_NEW" };

/**
 * The conflict-resolution rule (architecture doc §19/§22) between a
 * manually/CSV-entered trade and the same real-world trade later arriving
 * via broker sync:
 *
 * 1. If this exact broker trade was already synced before (same
 *    externalTradeId on an existing row), it's a no-op re-sync — skip.
 * 2. Else, if an existing MANUAL or CSV_IMPORT trade matches on the
 *    objective facts (symbol, segment, side, quantity, price) and was
 *    logged on the same calendar day, treat the broker trade as the
 *    authoritative record of that SAME trade: the existing row gets
 *    CLAIMED (its source/externalTradeId/brokerConnectionId get updated
 *    in place), not duplicated. Deliberately keeps the same trade `id` —
 *    any journal entries already linked to it stay linked; the user
 *    doesn't lose their notes just because the broker confirmed the fill.
 * 3. Otherwise it's a genuinely new trade — insert.
 *
 * Match tolerance: financial fields (symbol/segment/side/quantity/price)
 * must match EXACTLY — those are objective facts, not something to fuzz.
 * Only the calendar day is compared for timestamp, not exact time, since
 * manual entry is realistically imprecise about exact execution time
 * (a user typing "9:15am" vs. the broker's "09:15:23.451") while still
 * being precise about what and how much they traded.
 *
 * Caller contract: this function does not mutate `existingTrades` or
 * track claims across calls. When resolving a BATCH of incoming trades,
 * the caller must remove a trade from the candidate pool once it's been
 * claimed by CLAIM_MANUAL_TRADE, before resolving the next incoming
 * trade — otherwise two distinct broker trades could both match (and
 * both try to claim) the same manual row. See `resolveBatch` below,
 * which does this correctly; prefer it over calling
 * `resolveIncomingTrade` directly in a loop.
 */
export function resolveIncomingTrade(
  incoming: IncomingBrokerTrade,
  existingTrades: ExistingTradeForMatch[],
): ConflictResolution {
  const alreadySynced = existingTrades.find(
    (t) => t.externalTradeId !== null && t.externalTradeId === incoming.externalTradeId,
  );
  if (alreadySynced) {
    return { action: "SKIP_ALREADY_SYNCED", existingTradeId: alreadySynced.id };
  }

  const manualMatch = existingTrades.find(
    (t) =>
      t.source !== "BROKER_SYNC" &&
      t.symbol === incoming.symbol &&
      t.segment === incoming.segment &&
      t.side === incoming.side &&
      t.quantity === incoming.quantity &&
      t.price === incoming.price &&
      sameCalendarDay(t.tradedAt, incoming.tradedAt),
  );
  if (manualMatch) {
    return { action: "CLAIM_MANUAL_TRADE", existingTradeId: manualMatch.id };
  }

  return { action: "INSERT_NEW" };
}

export interface BatchResolution {
  incoming: IncomingBrokerTrade;
  resolution: ConflictResolution;
}

/** Resolves a whole batch of incoming broker trades against one pool of
 * existing trades, correctly preventing two incoming trades from both
 * claiming the same manual row (see the contract note above). */
export function resolveBatch(
  incomingTrades: IncomingBrokerTrade[],
  existingTrades: ExistingTradeForMatch[],
): BatchResolution[] {
  let pool = existingTrades;
  const results: BatchResolution[] = [];

  for (const incoming of incomingTrades) {
    const resolution = resolveIncomingTrade(incoming, pool);
    results.push({ incoming, resolution });
    if (resolution.action === "CLAIM_MANUAL_TRADE" || resolution.action === "SKIP_ALREADY_SYNCED") {
      pool = pool.filter((t) => t.id !== resolution.existingTradeId);
    }
  }

  return results;
}

function sameCalendarDay(a: string, b: string): boolean {
  return new Date(a).toISOString().slice(0, 10) === new Date(b).toISOString().slice(0, 10);
}
