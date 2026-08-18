import { CreateTradeInput, Trade } from "@stock-journal/shared";

/**
 * This is a deliberate, documented duplication of the matching logic in
 * packages/domain-logic/src/conflict-resolution/resolve-trade.ts
 * (Phase 2's manual-vs-broker conflict resolution), NOT a copy-paste
 * oversight. That package also exports AWS KMS and CSV-parsing code
 * meant for apps/core and apps/workflows; importing its barrel here
 * would pull Node-oriented dependencies into the browser bundle for the
 * sake of ~15 lines of pure matching logic. If this drifts out of sync
 * with the server-side version, the failure mode is a missed duplicate
 * detection on reconnect (annoying — the user just sees an extra
 * pending trade to deal with) rather than a security or data-integrity
 * issue, so the duplication risk here is low-stakes enough to accept for
 * the bundle-size/dependency-isolation win.
 *
 * The rule (same as server-side): a queued offline trade matches an
 * existing server-side trade if they agree on symbol/segment/side/
 * quantity/price and were traded the same calendar day — objective
 * facts, not fuzzy-matched. This catches the case where a trade was
 * already synced from a broker (or entered on another device) while
 * this device was offline, so reconnecting doesn't create a duplicate.
 */
export function findMatchingServerTrade(
  queued: CreateTradeInput,
  serverTrades: Trade[],
): Trade | null {
  return (
    serverTrades.find(
      (t) =>
        t.symbol === queued.symbol.toUpperCase() &&
        t.segment === queued.segment &&
        t.side === queued.side &&
        t.quantity === queued.quantity &&
        t.price === queued.price &&
        sameCalendarDay(t.tradedAt, queued.tradedAt),
    ) ?? null
  );
}

function sameCalendarDay(a: string, b: string): boolean {
  return a.slice(0, 10) === b.slice(0, 10);
}
