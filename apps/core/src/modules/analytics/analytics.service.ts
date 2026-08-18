import { Injectable } from "@nestjs/common";
import { AnalyticsDeepDive, AnalyticsOverview, Trade } from "@stock-journal/shared";
import { PrismaService } from "../../common/prisma.service";
import {
  computeDayOfWeekPerformance,
  computeMonthPerformance,
  computeSegmentPerformance,
  computeTagPerformance,
} from "./business-logic/deep-dive";
import {
  computeCalendarFromDailySummaries,
  computeEquityCurveFromDailySummaries,
  computeSummaryFromDailySummaries,
  todayIstDateOnly,
} from "./business-logic/from-daily-summaries";
import {
  computeCalendarHeatmap,
  computeEquityCurve,
  computePerformanceSummary,
  ClosedPosition,
  matchClosedPositions,
} from "./business-logic/pnl";

const DEFAULT_RANGE_DAYS = 90;

interface RangeMatch {
  rangeFrom: Date;
  rangeTo: Date;
  trades: Array<{ id: string; tags: string[]; tradedAt: Date }>;
  closedInRange: ClosedPosition[];
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Two paths, chosen by whether the requested range is entirely in the
   * past:
   *
   * - Fully historical (rangeTo < today IST): read straight from
   *   DailySummary — no trade fetching, no FIFO matching. This is the
   *   Phase 3 pre-aggregation win, and it's the common case (viewing
   *   last month, generating a report for a past quarter, tax-prep
   *   pulling a full financial year).
   * - Includes today: falls back to the exact same live computation
   *   Phase 1 always did. Deliberately NOT partially merged with
   *   whatever pre-aggregated days might already exist within that
   *   range — see the architecture note in from-daily-summaries.ts for
   *   why that tradeoff was made (correctness risk vs. a narrower
   *   performance win that's less common anyway, since "includes today"
   *   requests are usually short default ranges, not a full year).
   */
  async getOverview(userId: string, from?: string, to?: string): Promise<AnalyticsOverview> {
    const rangeTo = to ? new Date(to) : new Date();
    const rangeFrom = from
      ? new Date(from)
      : new Date(rangeTo.getTime() - DEFAULT_RANGE_DAYS * 86_400_000);

    if (rangeTo < todayIstDateOnly()) {
      return this.getOverviewFromPreAggregated(userId, rangeFrom, rangeTo);
    }

    const { trades, closedInRange } = await this.matchRange(userId, rangeFrom, rangeTo);
    const tradesInRange = trades.filter((t) => t.tradedAt >= rangeFrom && t.tradedAt <= rangeTo).length;

    return {
      range: { from: rangeFrom.toISOString(), to: rangeTo.toISOString() },
      summary: computePerformanceSummary(tradesInRange, closedInRange),
      equityCurve: computeEquityCurve(closedInRange),
      calendar: computeCalendarHeatmap(closedInRange),
    };
  }

  /** Deep-dive (segment/day-of-week/month/tag breakdowns) always
   * computes live — DailySummary only stores day-level aggregate totals,
   * not the position-level granularity these breakdowns need. See
   * DailySummary's schema comment; extending pre-aggregation to cover
   * this is a real follow-up, not an oversight, just out of this
   * phase's scope. */
  async getDeepDive(userId: string, from?: string, to?: string): Promise<AnalyticsDeepDive> {
    const rangeTo = to ? new Date(to) : new Date();
    const rangeFrom = from
      ? new Date(from)
      : new Date(rangeTo.getTime() - DEFAULT_RANGE_DAYS * 86_400_000);

    const { trades, closedInRange } = await this.matchRange(userId, rangeFrom, rangeTo);
    const tradeTagsById = new Map(trades.map((t) => [t.id, t.tags]));

    return {
      range: { from: rangeFrom.toISOString(), to: rangeTo.toISOString() },
      bySegment: computeSegmentPerformance(closedInRange),
      byDayOfWeek: computeDayOfWeekPerformance(closedInRange),
      byMonth: computeMonthPerformance(closedInRange),
      byTag: computeTagPerformance(closedInRange, tradeTagsById),
    };
  }

  private async getOverviewFromPreAggregated(
    userId: string,
    rangeFrom: Date,
    rangeTo: Date,
  ): Promise<AnalyticsOverview> {
    const [rows, totalTradeCount] = await Promise.all([
      this.prisma.dailySummary.findMany({
        where: { userId, date: { gte: rangeFrom, lte: rangeTo } },
        orderBy: { date: "asc" },
      }),
      this.prisma.trade.count({
        where: { userId, tradedAt: { gte: rangeFrom, lte: rangeTo } },
      }),
    ]);

    const dailySummaryRows = rows.map((r) => ({
      date: r.date.toISOString().slice(0, 10),
      totalPnl: Number(r.totalPnl),
      totalFees: Number(r.totalFees),
      winPnl: Number(r.winPnl),
      lossPnl: Number(r.lossPnl),
      capitalDeployed: Number(r.capitalDeployed),
      closedTrades: r.closedTrades,
      winCount: r.winCount,
      lossCount: r.lossCount,
    }));

    return {
      range: { from: rangeFrom.toISOString(), to: rangeTo.toISOString() },
      summary: computeSummaryFromDailySummaries(dailySummaryRows, totalTradeCount),
      equityCurve: computeEquityCurveFromDailySummaries(dailySummaryRows),
      calendar: computeCalendarFromDailySummaries(dailySummaryRows),
    };
  }

  /** Shared by the live overview path and deep-dive: fetch full history
   * (FIFO needs it to correctly identify already-open lots), match it,
   * then filter the resulting closed positions down to the requested
   * display range. */
  private async matchRange(userId: string, rangeFrom: Date, rangeTo: Date): Promise<RangeMatch> {
    const trades = await this.prisma.trade.findMany({
      where: { userId },
      orderBy: { tradedAt: "asc" },
    });

    const asSharedTrades: Trade[] = trades.map((t) => ({
      id: t.id,
      userId: t.userId,
      symbol: t.symbol,
      segment: t.segment,
      side: t.side,
      quantity: Number(t.quantity),
      price: Number(t.price),
      fees: Number(t.fees),
      tradedAt: t.tradedAt.toISOString(),
      source: t.source,
      externalTradeId: t.externalTradeId,
      brokerConnectionId: t.brokerConnectionId,
      notes: t.notes,
      tags: t.tags,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));

    const allClosedPositions = matchClosedPositions(asSharedTrades);
    const closedInRange = allClosedPositions.filter((p) => {
      const exit = new Date(p.exitDate).getTime();
      return exit >= rangeFrom.getTime() && exit <= rangeTo.getTime();
    });

    return { rangeFrom, rangeTo, trades, closedInRange };
  }
}
