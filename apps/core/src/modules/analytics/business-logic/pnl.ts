import {
  CalendarHeatmapDay,
  EquityCurvePoint,
  PerformanceSummary,
  Trade,
  TradeSegment,
  TradeSide,
} from "@stock-journal/shared";

export interface ClosedPosition {
  symbol: string;
  segment: TradeSegment;
  /** The side that opened this position — BUY for a long, SELL for a short. */
  openSide: TradeSide;
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  entryDate: string;
  exitDate: string;
  fees: number;
  /** Realized P&L for this matched quantity, net of proportional fees
   * from both the opening and closing legs. */
  pnl: number;
  /** IDs of the two trades that produced this closed position. Added for
   * tag-based analytics (a position needs to trace back to its source
   * trades' tags to attribute P&L by tag) — see
   * analytics/business-logic/deep-dive.ts. Purely additive; nothing
   * about the matching algorithm or existing fields changed to add
   * these. */
  entryTradeId: string;
  exitTradeId: string;
}

interface Lot {
  tradeId: string;
  side: TradeSide;
  remainingQuantity: number;
  price: number;
  feePerUnit: number;
  tradedAt: string;
}

/**
 * Matches trades into realized closed positions using FIFO per
 * (symbol, segment). Opposite-side trades close the oldest open lots
 * first. Supports both long (BUY-then-SELL) and short (SELL-then-BUY)
 * positions — this is intraday/F&O-relevant, not just delivery equity.
 *
 * Trades within the same (symbol, segment) group that never get an
 * opposite-side match remain open and are simply excluded from the
 * output — they contribute no realized P&L yet.
 */
export function matchClosedPositions(trades: Trade[]): ClosedPosition[] {
  const groups = new Map<string, Trade[]>();
  for (const trade of trades) {
    const key = `${trade.symbol}|${trade.segment}`;
    const group = groups.get(key) ?? [];
    group.push(trade);
    groups.set(key, group);
  }

  const closed: ClosedPosition[] = [];

  for (const [key, groupTrades] of groups) {
    const [symbol, segment] = key.split("|") as [string, TradeSegment];
    const sorted = [...groupTrades].sort(
      (a, b) => new Date(a.tradedAt).getTime() - new Date(b.tradedAt).getTime(),
    );

    const queue: Lot[] = [];

    for (const trade of sorted) {
      let remaining = trade.quantity;
      const feePerUnit = trade.quantity > 0 ? trade.fees / trade.quantity : 0;

      while (remaining > 0 && queue.length > 0 && queue[0].side !== trade.side) {
        const lot = queue[0];
        const matchedQty = Math.min(lot.remainingQuantity, remaining);

        // entryPrice is always the opening lot's price and exitPrice is
        // always the closing trade's price, regardless of direction —
        // only the SIGN of the P&L depends on long vs. short.
        const isLong = lot.side === "BUY";
        const entryPrice = lot.price;
        const exitPrice = trade.price;
        const grossPnl = isLong
          ? (exitPrice - entryPrice) * matchedQty // long: profit when price rises
          : (entryPrice - exitPrice) * matchedQty; // short: profit when price falls
        const matchedFees = lot.feePerUnit * matchedQty + feePerUnit * matchedQty;

        closed.push({
          symbol,
          segment,
          openSide: lot.side,
          quantity: matchedQty,
          entryPrice,
          exitPrice,
          entryDate: lot.tradedAt,
          exitDate: trade.tradedAt,
          fees: matchedFees,
          pnl: grossPnl - matchedFees,
          entryTradeId: lot.tradeId,
          exitTradeId: trade.id,
        });

        lot.remainingQuantity -= matchedQty;
        remaining -= matchedQty;
        if (lot.remainingQuantity <= 0) queue.shift();
      }

      if (remaining > 0) {
        queue.push({
          tradeId: trade.id,
          side: trade.side,
          remainingQuantity: remaining,
          price: trade.price,
          feePerUnit,
          tradedAt: trade.tradedAt,
        });
      }
    }
  }

  return closed.sort((a, b) => new Date(a.exitDate).getTime() - new Date(b.exitDate).getTime());
}

export function computePerformanceSummary(
  totalTradeCount: number,
  closedPositions: ClosedPosition[],
): PerformanceSummary {
  const winners = closedPositions.filter((p) => p.pnl > 0);
  const losers = closedPositions.filter((p) => p.pnl < 0);

  const avgWin = winners.length > 0 ? sum(winners.map((p) => p.pnl)) / winners.length : 0;
  const avgLoss = losers.length > 0 ? sum(losers.map((p) => p.pnl)) / losers.length : 0;

  return {
    totalTrades: totalTradeCount,
    closedTrades: closedPositions.length,
    winRate: closedPositions.length > 0 ? winners.length / closedPositions.length : 0,
    avgWin,
    avgLoss,
    profitFactor: losers.length > 0 ? avgWin / Math.abs(avgLoss) : null,
    totalPnl: sum(closedPositions.map((p) => p.pnl)),
    totalFees: sum(closedPositions.map((p) => p.fees)),
  };
}

/**
 * Cumulative P&L over time, plus a percentage return relative to
 * cumulative capital deployed (sum of entry value for every closed
 * position seen so far). This is a proxy, not a true portfolio return —
 * Phase 1 has no concept of account equity or capital allocation, so
 * "% of capital risked so far" is the most honest denominator available
 * without inventing a number. Revisit once a portfolio/capital model
 * exists (tracked as a follow-up, not silently assumed away).
 */
export function computeEquityCurve(closedPositions: ClosedPosition[]): EquityCurvePoint[] {
  const byDate = new Map<string, { pnl: number; capital: number }>();

  for (const position of closedPositions) {
    const date = position.exitDate.slice(0, 10);
    const entry = byDate.get(date) ?? { pnl: 0, capital: 0 };
    entry.pnl += position.pnl;
    entry.capital += position.entryPrice * position.quantity;
    byDate.set(date, entry);
  }

  const dates = [...byDate.keys()].sort();
  let cumulativePnl = 0;
  let cumulativeCapital = 0;

  return dates.map((date) => {
    const day = byDate.get(date)!;
    cumulativePnl += day.pnl;
    cumulativeCapital += day.capital;
    return {
      date,
      cumulativePnl,
      cumulativePnlPct: cumulativeCapital > 0 ? (cumulativePnl / cumulativeCapital) * 100 : 0,
    };
  });
}

export function computeCalendarHeatmap(closedPositions: ClosedPosition[]): CalendarHeatmapDay[] {
  const byDate = new Map<string, { pnl: number; count: number }>();

  for (const position of closedPositions) {
    const date = position.exitDate.slice(0, 10);
    const entry = byDate.get(date) ?? { pnl: 0, count: 0 };
    entry.pnl += position.pnl;
    entry.count += 1;
    byDate.set(date, entry);
  }

  return [...byDate.entries()]
    .map(([date, { pnl, count }]) => ({ date, pnl, tradeCount: count }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
