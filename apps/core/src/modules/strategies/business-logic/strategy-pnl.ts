import { Trade } from "@stock-journal/shared";
import { matchClosedPositions } from "../../analytics/business-logic/pnl";

export interface StrategyPnlSummary {
  realizedPnl: number;
  realizedFees: number;
  closedLegs: number;
  openLegCount: number;
}

/**
 * "Combined P&L" for a strategy sums the REALIZED P&L of each leg that
 * has itself been closed (bought then sold, or sold then bought — same
 * per-symbol FIFO matching used for the main dashboard, just scoped to
 * this strategy's leg trades instead of the user's whole history).
 *
 * What this deliberately does NOT do: value still-open legs. A bull call
 * spread with one leg closed and one still open has a real unrealized
 * P&L, but computing it needs a live/closing market price this system
 * has no feed for — `openLegCount` is reported so the UI can say "2 legs
 * still open" rather than silently implying the realized number is the
 * whole story.
 */
export function computeStrategyPnl(legTrades: Trade[]): StrategyPnlSummary {
  const closedPositions = matchClosedPositions(legTrades);

  // Net signed quantity per symbol+segment (BUY positive, SELL negative)
  // — anything nonzero has a remainder that was never closed out, i.e.
  // is still an open leg. Simpler and more obviously correct than trying
  // to infer "still open" from matchClosedPositions' aggregate output,
  // which doesn't preserve enough information to reconstruct this
  // (an earlier version of this function tried that and undercounted
  // partial closes).
  const netQuantityBySymbol = new Map<string, number>();
  for (const trade of legTrades) {
    const key = `${trade.symbol}|${trade.segment}`;
    const signedQuantity = trade.side === "BUY" ? trade.quantity : -trade.quantity;
    netQuantityBySymbol.set(key, (netQuantityBySymbol.get(key) ?? 0) + signedQuantity);
  }

  const openLegCount = [...netQuantityBySymbol.values()].filter(
    (net) => Math.abs(net) > 1e-9,
  ).length;

  return {
    realizedPnl: sum(closedPositions.map((p) => p.pnl)),
    realizedFees: sum(closedPositions.map((p) => p.fees)),
    closedLegs: closedPositions.length,
    openLegCount,
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
