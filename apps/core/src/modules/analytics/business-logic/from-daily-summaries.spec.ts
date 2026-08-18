import { Trade } from "@stock-journal/shared";
import {
  computeCalendarFromDailySummaries,
  computeDailySummaryRows,
  computeEquityCurveFromDailySummaries,
  computeSummaryFromDailySummaries,
  DailySummaryRow,
} from "./from-daily-summaries";
import { computeCalendarHeatmap, computeEquityCurve, computePerformanceSummary, matchClosedPositions } from "./pnl";

let idCounter = 0;
function makeTrade(overrides: Partial<Trade>): Trade {
  idCounter += 1;
  return {
    id: `trade-${idCounter}`,
    userId: "user-1",
    symbol: "RELIANCE",
    segment: "EQUITY_DELIVERY",
    side: "BUY",
    quantity: 10,
    price: 100,
    fees: 0,
    tradedAt: "2026-01-01T00:00:00.000Z",
    source: "MANUAL",
    externalTradeId: null,
    brokerConnectionId: null,
    notes: null,
    tags: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("computeSummaryFromDailySummaries", () => {
  it("sums win/loss pnl and counts correctly across multiple days", () => {
    const rows: DailySummaryRow[] = [
      { date: "2026-01-01", totalPnl: 100, totalFees: 5, winPnl: 150, lossPnl: -50, capitalDeployed: 1000, closedTrades: 2, winCount: 1, lossCount: 1 },
      { date: "2026-01-02", totalPnl: 200, totalFees: 3, winPnl: 200, lossPnl: 0, capitalDeployed: 500, closedTrades: 1, winCount: 1, lossCount: 0 },
    ];
    const summary = computeSummaryFromDailySummaries(rows, 10);

    expect(summary.totalTrades).toBe(10);
    expect(summary.closedTrades).toBe(3);
    expect(summary.totalPnl).toBe(300);
    expect(summary.totalFees).toBe(8);
    expect(summary.winRate).toBeCloseTo(2 / 3, 6);
    expect(summary.avgWin).toBeCloseTo(350 / 2, 6); // (150+200)/2 winners
    expect(summary.avgLoss).toBe(-50); // only one loser
    expect(summary.profitFactor).toBeCloseTo(175 / 50, 6);
  });

  it("returns null profitFactor with no losing days", () => {
    const rows: DailySummaryRow[] = [
      { date: "2026-01-01", totalPnl: 100, totalFees: 0, winPnl: 100, lossPnl: 0, capitalDeployed: 100, closedTrades: 1, winCount: 1, lossCount: 0 },
    ];
    expect(computeSummaryFromDailySummaries(rows, 1).profitFactor).toBeNull();
  });

  it("handles zero rows without dividing by zero", () => {
    const summary = computeSummaryFromDailySummaries([], 0);
    expect(summary.winRate).toBe(0);
    expect(summary.avgWin).toBe(0);
    expect(summary.profitFactor).toBeNull();
  });

  it("matches the live computePerformanceSummary exactly for an equivalent scenario", () => {
    // Build the same two-trade winner via live trades...
    const trades = [
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 120, tradedAt: "2026-01-01T10:00:00.000Z" }),
    ];
    const liveClosed = matchClosedPositions(trades);
    const liveSummary = computePerformanceSummary(2, liveClosed);

    // ...and the pre-aggregated equivalent of that same day.
    const rows: DailySummaryRow[] = [
      {
        date: "2026-01-01",
        totalPnl: liveSummary.totalPnl,
        totalFees: liveSummary.totalFees,
        winPnl: liveSummary.totalPnl, // one winning position
        lossPnl: 0,
        capitalDeployed: 1000,
        closedTrades: liveSummary.closedTrades,
        winCount: 1,
        lossCount: 0,
      },
    ];
    const reconstructed = computeSummaryFromDailySummaries(rows, 2);

    expect(reconstructed.totalPnl).toBe(liveSummary.totalPnl);
    expect(reconstructed.winRate).toBe(liveSummary.winRate);
    expect(reconstructed.closedTrades).toBe(liveSummary.closedTrades);
  });
});

describe("computeEquityCurveFromDailySummaries", () => {
  it("accumulates cumulativePnl and cumulativePnlPct across days", () => {
    const rows: DailySummaryRow[] = [
      { date: "2026-01-01", totalPnl: 100, totalFees: 0, winPnl: 100, lossPnl: 0, capitalDeployed: 1000, closedTrades: 1, winCount: 1, lossCount: 0 },
      { date: "2026-01-02", totalPnl: -20, totalFees: 0, winPnl: 0, lossPnl: -20, capitalDeployed: 500, closedTrades: 1, winCount: 0, lossCount: 1 },
    ];
    const curve = computeEquityCurveFromDailySummaries(rows);
    expect(curve[0]).toMatchObject({ date: "2026-01-01", cumulativePnl: 100 });
    expect(curve[1].cumulativePnl).toBe(80);
    expect(curve[1].cumulativePnlPct).toBeCloseTo((80 / 1500) * 100, 6);
  });

  it("matches the live computeEquityCurve exactly given the same capital-deployed figures", () => {
    const trades = [
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 110, tradedAt: "2026-01-01T10:00:00.000Z" }),
    ];
    const liveCurve = computeEquityCurve(matchClosedPositions(trades));

    const rows: DailySummaryRow[] = [
      {
        date: "2026-01-01",
        totalPnl: liveCurve[0].cumulativePnl,
        totalFees: 0,
        winPnl: liveCurve[0].cumulativePnl,
        lossPnl: 0,
        capitalDeployed: 10 * 100, // matches computeEquityCurve's entryPrice × quantity
        closedTrades: 1,
        winCount: 1,
        lossCount: 0,
      },
    ];
    const reconstructed = computeEquityCurveFromDailySummaries(rows);
    expect(reconstructed[0].cumulativePnl).toBe(liveCurve[0].cumulativePnl);
    expect(reconstructed[0].cumulativePnlPct).toBeCloseTo(liveCurve[0].cumulativePnlPct, 6);
  });
});

describe("computeCalendarFromDailySummaries", () => {
  it("maps rows directly to calendar heatmap shape", () => {
    const rows: DailySummaryRow[] = [
      { date: "2026-01-01", totalPnl: 100, totalFees: 0, winPnl: 100, lossPnl: 0, capitalDeployed: 0, closedTrades: 2, winCount: 2, lossCount: 0 },
    ];
    expect(computeCalendarFromDailySummaries(rows)).toEqual([{ date: "2026-01-01", pnl: 100, tradeCount: 2 }]);
  });

  it("matches the live computeCalendarHeatmap exactly for an equivalent day", () => {
    const trades = [
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 120, tradedAt: "2026-01-01T10:00:00.000Z" }),
    ];
    const liveCalendar = computeCalendarHeatmap(matchClosedPositions(trades));

    const rows: DailySummaryRow[] = [
      { date: "2026-01-01", totalPnl: liveCalendar[0].pnl, totalFees: 0, winPnl: liveCalendar[0].pnl, lossPnl: 0, capitalDeployed: 0, closedTrades: liveCalendar[0].tradeCount, winCount: 1, lossCount: 0 },
    ];
    expect(computeCalendarFromDailySummaries(rows)).toEqual(liveCalendar);
  });
});

describe("computeDailySummaryRows", () => {
  it("groups closed positions by exit day", () => {
    const trades = [
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 110, tradedAt: "2026-01-01T10:00:00.000Z" }), // closes same day
      makeTrade({ side: "BUY", quantity: 5, price: 200, tradedAt: "2026-01-02T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 5, price: 190, tradedAt: "2026-01-02T10:00:00.000Z" }), // closes next day, a loss
    ];
    const rows = computeDailySummaryRows(matchClosedPositions(trades));

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ date: "2026-01-01", totalPnl: 100, winCount: 1, lossCount: 0 });
    expect(rows[1]).toMatchObject({ date: "2026-01-02", totalPnl: -50, winCount: 0, lossCount: 1 });
  });

  it("returns an empty array for no closed positions", () => {
    expect(computeDailySummaryRows([])).toEqual([]);
  });

  it("sorts rows by date ascending", () => {
    const trades = [
      makeTrade({ symbol: "A", side: "BUY", quantity: 1, price: 10, tradedAt: "2026-03-01T09:00:00.000Z" }),
      makeTrade({ symbol: "A", side: "SELL", quantity: 1, price: 11, tradedAt: "2026-03-01T10:00:00.000Z" }),
      makeTrade({ symbol: "B", side: "BUY", quantity: 1, price: 10, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ symbol: "B", side: "SELL", quantity: 1, price: 11, tradedAt: "2026-01-01T10:00:00.000Z" }),
    ];
    const rows = computeDailySummaryRows(matchClosedPositions(trades));
    expect(rows.map((r) => r.date)).toEqual(["2026-01-01", "2026-03-01"]);
  });
});

describe("round-trip: live computation === pre-aggregate then reconstruct", () => {
  it("produces an identical PerformanceSummary whether computed live or via the pre-aggregation pipeline", () => {
    const trades = [
      makeTrade({ symbol: "INFY", side: "BUY", quantity: 10, price: 1500, fees: 5, tradedAt: "2026-01-05T09:00:00.000Z" }),
      makeTrade({ symbol: "INFY", side: "SELL", quantity: 10, price: 1550, fees: 5, tradedAt: "2026-01-05T10:00:00.000Z" }),
      makeTrade({ symbol: "TCS", side: "BUY", quantity: 5, price: 3800, fees: 3, tradedAt: "2026-01-06T09:00:00.000Z" }),
      makeTrade({ symbol: "TCS", side: "SELL", quantity: 5, price: 3700, fees: 3, tradedAt: "2026-01-06T10:00:00.000Z" }),
      makeTrade({ symbol: "HDFC", side: "BUY", quantity: 8, price: 1600, tradedAt: "2026-01-07T09:00:00.000Z" }),
      makeTrade({ symbol: "HDFC", side: "SELL", quantity: 8, price: 1650, tradedAt: "2026-01-07T10:00:00.000Z" }),
    ];

    const closed = matchClosedPositions(trades);

    // Path A: compute live, exactly as the "includes today" request path does.
    const liveSummary = computePerformanceSummary(trades.length, closed);
    const liveCurve = computeEquityCurve(closed);
    const liveCalendar = computeCalendarHeatmap(closed);

    // Path B: pre-aggregate into DailySummary-shaped rows (what the cron
    // does), then reconstruct — exactly what the "fully historical range"
    // request path does.
    const rows = computeDailySummaryRows(closed);
    const reconstructedSummary = computeSummaryFromDailySummaries(rows, trades.length);
    const reconstructedCurve = computeEquityCurveFromDailySummaries(rows);
    const reconstructedCalendar = computeCalendarFromDailySummaries(rows);

    expect(reconstructedSummary).toEqual(liveSummary);
    expect(reconstructedCurve).toEqual(liveCurve);
    expect(reconstructedCalendar).toEqual(liveCalendar);
  });
});
