import { PerformanceBucket, TagPerformanceBucket } from "@stock-journal/shared";
import { ClosedPosition } from "./pnl";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function computeSegmentPerformance(closedPositions: ClosedPosition[]): PerformanceBucket[] {
  return bucketBy(closedPositions, (p) => p.segment);
}

/**
 * Uses UTC day-of-week deliberately, not server-local time — this is
 * safe (not a repeat of the Phase 2 IST-timestamp bug) specifically
 * because NSE's 09:15–15:30 IST trading session falls entirely within
 * 03:45–10:00 UTC, which never crosses a UTC day boundary. A trade
 * timestamp genuinely inside NSE market hours has the same calendar day
 * in UTC and IST. This reasoning does NOT extend to month/year
 * bucketing near a year boundary in a different market's session window
 * if this function is ever reused elsewhere — it's specifically
 * NSE-hours-safe, not universally safe.
 */
export function computeDayOfWeekPerformance(closedPositions: ClosedPosition[]): PerformanceBucket[] {
  return bucketBy(closedPositions, (p) => DAY_NAMES[new Date(p.exitDate).getUTCDay()]);
}

export function computeMonthPerformance(closedPositions: ClosedPosition[]): PerformanceBucket[] {
  return bucketBy(closedPositions, (p) => p.exitDate.slice(0, 7)); // YYYY-MM
}

/**
 * A closed position's tags are the UNION of its entry trade's tags and
 * its exit trade's tags — a user might tag the entry ("breakout-setup")
 * and separately tag the exit ("target-hit"), and both describe
 * something real about how that trade went. `tradeTagsById` is supplied
 * by the caller (a DB lookup) rather than fetched here, keeping this
 * function pure and testable without touching Prisma.
 */
export function computeTagPerformance(
  closedPositions: ClosedPosition[],
  tradeTagsById: Map<string, string[]>,
): TagPerformanceBucket[] {
  const byTag = new Map<string, ClosedPosition[]>();

  for (const position of closedPositions) {
    const tags = new Set([
      ...(tradeTagsById.get(position.entryTradeId) ?? []),
      ...(tradeTagsById.get(position.exitTradeId) ?? []),
    ]);
    for (const tag of tags) {
      const list = byTag.get(tag) ?? [];
      list.push(position);
      byTag.set(tag, list);
    }
  }

  return [...byTag.entries()]
    .map(([tag, positions]) => ({ tag, ...toBucketStats(positions) }))
    .sort((a, b) => b.totalPnl - a.totalPnl);
}

function bucketBy(
  positions: ClosedPosition[],
  keyFn: (p: ClosedPosition) => string,
): PerformanceBucket[] {
  const groups = new Map<string, ClosedPosition[]>();
  for (const position of positions) {
    const key = keyFn(position);
    const list = groups.get(key) ?? [];
    list.push(position);
    groups.set(key, list);
  }
  return [...groups.entries()].map(([label, list]) => ({ label, ...toBucketStats(list) }));
}

function toBucketStats(positions: ClosedPosition[]): Omit<PerformanceBucket, "label"> {
  const winners = positions.filter((p) => p.pnl > 0);
  return {
    totalPnl: sum(positions.map((p) => p.pnl)),
    closedTrades: positions.length,
    winRate: positions.length > 0 ? winners.length / positions.length : 0,
  };
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
