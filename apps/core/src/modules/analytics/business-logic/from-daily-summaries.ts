import { CalendarHeatmapDay, EquityCurvePoint, PerformanceSummary } from "@stock-journal/shared";
import { ClosedPosition } from "./pnl";

/** Shape of a DailySummary row, decoupled from Prisma's generated type
 * (same pattern as elsewhere in this codebase — business logic never
 * imports from `generated/prisma-client` directly). `date` is the
 * YYYY-MM-DD string form. */
export interface DailySummaryRow {
  date: string;
  totalPnl: number;
  totalFees: number;
  winPnl: number;
  lossPnl: number;
  capitalDeployed: number;
  closedTrades: number;
  winCount: number;
  lossCount: number;
}

/**
 * Reconstructs a PerformanceSummary purely from pre-aggregated rows —
 * used when a requested analytics range is ENTIRELY in the past (see
 * AnalyticsService.getOverview), skipping trade fetching and FIFO
 * matching altogether. `totalTradeCount` still has to come from the
 * caller (a row count query) since raw trade count isn't something
 * DailySummary tracks (it tracks CLOSED positions, a different number —
 * see PerformanceSummary's own distinction between totalTrades and
 * closedTrades).
 */
export function computeSummaryFromDailySummaries(
  rows: DailySummaryRow[],
  totalTradeCount: number,
): PerformanceSummary {
  const closedTrades = sum(rows.map((r) => r.closedTrades));
  const winCount = sum(rows.map((r) => r.winCount));
  const lossCount = sum(rows.map((r) => r.lossCount));
  const totalWinPnl = sum(rows.map((r) => r.winPnl));
  const totalLossPnl = sum(rows.map((r) => r.lossPnl));

  const avgWin = winCount > 0 ? totalWinPnl / winCount : 0;
  const avgLoss = lossCount > 0 ? totalLossPnl / lossCount : 0;

  return {
    totalTrades: totalTradeCount,
    closedTrades,
    winRate: closedTrades > 0 ? winCount / closedTrades : 0,
    avgWin,
    avgLoss,
    profitFactor: lossCount > 0 ? avgWin / Math.abs(avgLoss) : null,
    totalPnl: sum(rows.map((r) => r.totalPnl)),
    totalFees: sum(rows.map((r) => r.totalFees)),
  };
}

/**
 * Rows are assumed already sorted by date ascending — the caller's DB
 * query is responsible for that (ORDER BY date ASC), same contract as
 * every other date-ordered function in this codebase. Reconstructs
 * cumulativePnlPct identically to the live computeEquityCurve (same
 * "% of capital deployed so far" definition — see that function's doc
 * comment for why that denominator was chosen), since DailySummary
 * stores exactly the per-day capital-deployed figure needed for it.
 */
export function computeEquityCurveFromDailySummaries(rows: DailySummaryRow[]): EquityCurvePoint[] {
  let cumulativePnl = 0;
  let cumulativeCapital = 0;

  return rows.map((row) => {
    cumulativePnl += row.totalPnl;
    cumulativeCapital += row.capitalDeployed;
    return {
      date: row.date,
      cumulativePnl,
      cumulativePnlPct: cumulativeCapital > 0 ? (cumulativePnl / cumulativeCapital) * 100 : 0,
    };
  });
}

export function computeCalendarFromDailySummaries(rows: DailySummaryRow[]): CalendarHeatmapDay[] {
  return rows.map((row) => ({
    date: row.date,
    pnl: row.totalPnl,
    tradeCount: row.closedTrades,
  }));
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** "Today" in IST, as a UTC-midnight Date — matches how DailySummary's
 * `date` column is stored and is the boundary both the cron (what's safe
 * to pre-aggregate) and AnalyticsService (what's safe to read from
 * pre-aggregated rows vs. must be computed live) need to agree on
 * exactly. Defined once, here, rather than in each of those two places
 * separately — an earlier draft had it duplicated and this is exactly
 * the kind of thing that quietly drifts out of sync between two copies. */
export function todayIstDateOnly(): Date {
  const now = new Date();
  const istMs = now.getTime() + 5.5 * 60 * 60 * 1000;
  const ist = new Date(istMs);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
}

export interface ComputedDailySummary {
  date: string;
  totalPnl: number;
  totalFees: number;
  winPnl: number;
  lossPnl: number;
  capitalDeployed: number;
  closedTrades: number;
  winCount: number;
  lossCount: number;
}

/**
 * The other direction from the three functions above: takes a set of
 * closed positions (from matchClosedPositions, the SAME function the
 * live path uses — see this file's module doc) and groups them into
 * one row per exit day. This is exactly what DailySummaryCronService
 * upserts nightly; kept pure and separate from that service so it's
 * testable without touching Prisma or @nestjs/schedule.
 */
export function computeDailySummaryRows(closedPositions: ClosedPosition[]): ComputedDailySummary[] {
  const byDate = new Map<string, ClosedPosition[]>();
  for (const position of closedPositions) {
    const date = position.exitDate.slice(0, 10);
    const list = byDate.get(date) ?? [];
    list.push(position);
    byDate.set(date, list);
  }

  return [...byDate.entries()]
    .map(([date, positions]) => {
      const winners = positions.filter((p) => p.pnl > 0);
      const losers = positions.filter((p) => p.pnl < 0);
      return {
        date,
        totalPnl: sum(positions.map((p) => p.pnl)),
        totalFees: sum(positions.map((p) => p.fees)),
        winPnl: sum(winners.map((p) => p.pnl)),
        lossPnl: sum(losers.map((p) => p.pnl)),
        capitalDeployed: sum(positions.map((p) => p.entryPrice * p.quantity)),
        closedTrades: positions.length,
        winCount: winners.length,
        lossCount: losers.length,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}
