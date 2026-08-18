import { Trade } from "@stock-journal/shared";
import {
  computeCalendarHeatmap,
  computeEquityCurve,
  computePerformanceSummary,
  matchClosedPositions,
} from "./pnl";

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

describe("matchClosedPositions — long positions", () => {
  it("matches a simple buy-then-sell into one closed position with correct sign", () => {
    const trades = [
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 110, tradedAt: "2026-01-02T09:00:00.000Z" }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ quantity: 10, entryPrice: 100, exitPrice: 110, pnl: 100 });
  });

  it("produces a negative pnl when a long position loses money", () => {
    const trades = [
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 90, tradedAt: "2026-01-02T09:00:00.000Z" }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed[0].pnl).toBe(-100);
  });

  it("FIFO-matches multiple buy lots against a single larger sell", () => {
    const trades = [
      makeTrade({ side: "BUY", quantity: 5, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "BUY", quantity: 5, price: 120, tradedAt: "2026-01-02T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 130, tradedAt: "2026-01-03T09:00:00.000Z" }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed).toHaveLength(2);
    // FIFO: the first (cheaper) lot closes first
    expect(closed[0]).toMatchObject({ entryPrice: 100, exitPrice: 130, quantity: 5, pnl: 150 });
    expect(closed[1]).toMatchObject({ entryPrice: 120, exitPrice: 130, quantity: 5, pnl: 50 });
  });

  it("leaves a partially-closed long lot unmatched (no phantom P&L)", () => {
    const trades = [
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 4, price: 110, tradedAt: "2026-01-02T09:00:00.000Z" }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed).toHaveLength(1);
    expect(closed[0].quantity).toBe(4);
    // remaining 6 units of the original buy stay open — not reflected as
    // a closed position at all, which is the point of this test.
  });
});

describe("matchClosedPositions — short positions", () => {
  it("computes a PROFIT for a short position where price falls (regression: this was inverted)", () => {
    const trades = [
      makeTrade({ side: "SELL", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "BUY", quantity: 10, price: 90, tradedAt: "2026-01-02T09:00:00.000Z" }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed).toHaveLength(1);
    expect(closed[0].openSide).toBe("SELL");
    expect(closed[0].entryPrice).toBe(100);
    expect(closed[0].exitPrice).toBe(90);
    // Sold high, bought back low -> profit, not loss.
    expect(closed[0].pnl).toBe(100);
  });

  it("computes a LOSS for a short position where price rises", () => {
    const trades = [
      makeTrade({ side: "SELL", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "BUY", quantity: 10, price: 115, tradedAt: "2026-01-02T09:00:00.000Z" }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed[0].pnl).toBe(-150);
  });
});

describe("matchClosedPositions — fees", () => {
  it("prorates fees from both legs into the matched position", () => {
    const trades = [
      makeTrade({
        side: "BUY",
        quantity: 10,
        price: 100,
        fees: 20, // 2/unit
        tradedAt: "2026-01-01T09:00:00.000Z",
      }),
      makeTrade({
        side: "SELL",
        quantity: 10,
        price: 110,
        fees: 10, // 1/unit
        tradedAt: "2026-01-02T09:00:00.000Z",
      }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed[0].fees).toBe(30);
    expect(closed[0].pnl).toBe(100 - 30); // gross 100, minus 30 total fees
  });
});

describe("matchClosedPositions — grouping", () => {
  it("does not cross-match different symbols or segments", () => {
    const trades = [
      makeTrade({ symbol: "RELIANCE", side: "BUY", quantity: 10, price: 100 }),
      makeTrade({ symbol: "TCS", side: "SELL", quantity: 10, price: 3000 }),
      makeTrade({
        symbol: "RELIANCE",
        segment: "EQUITY_INTRADAY",
        side: "SELL",
        quantity: 10,
        price: 200,
      }),
    ];
    const closed = matchClosedPositions(trades);
    expect(closed).toHaveLength(0); // no opposite-side match within the same symbol+segment
  });
});

describe("matchClosedPositions — trade ID attribution", () => {
  it("records which specific trades produced a closed position", () => {
    const entryTrade = makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" });
    const exitTrade = makeTrade({ side: "SELL", quantity: 10, price: 110, tradedAt: "2026-01-02T09:00:00.000Z" });
    const closed = matchClosedPositions([entryTrade, exitTrade]);
    expect(closed[0].entryTradeId).toBe(entryTrade.id);
    expect(closed[0].exitTradeId).toBe(exitTrade.id);
  });

  it("attributes each split FIFO match to its own correct entry trade", () => {
    const lot1 = makeTrade({ id: "lot-1", side: "BUY", quantity: 5, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" });
    const lot2 = makeTrade({ id: "lot-2", side: "BUY", quantity: 5, price: 120, tradedAt: "2026-01-02T09:00:00.000Z" });
    const exit = makeTrade({ id: "exit-1", side: "SELL", quantity: 10, price: 130, tradedAt: "2026-01-03T09:00:00.000Z" });

    const closed = matchClosedPositions([lot1, lot2, exit]);
    expect(closed).toHaveLength(2);
    expect(closed[0]).toMatchObject({ entryTradeId: "lot-1", exitTradeId: "exit-1" });
    expect(closed[1]).toMatchObject({ entryTradeId: "lot-2", exitTradeId: "exit-1" });
  });
});

describe("computePerformanceSummary", () => {
  it("computes win rate, avg win/loss, and profit factor", () => {
    const closed = matchClosedPositions([
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 120, tradedAt: "2026-01-02T09:00:00.000Z" }), // +200
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-03T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 90, tradedAt: "2026-01-04T09:00:00.000Z" }), // -100
    ]);
    const summary = computePerformanceSummary(4, closed);
    expect(summary.closedTrades).toBe(2);
    expect(summary.winRate).toBe(0.5);
    expect(summary.avgWin).toBe(200);
    expect(summary.avgLoss).toBe(-100);
    expect(summary.profitFactor).toBe(2);
    expect(summary.totalPnl).toBe(100);
  });

  it("returns null profitFactor when there are no losing trades yet", () => {
    const closed = matchClosedPositions([
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 120, tradedAt: "2026-01-02T09:00:00.000Z" }),
    ]);
    expect(computePerformanceSummary(2, closed).profitFactor).toBeNull();
  });

  it("handles zero closed trades without dividing by zero", () => {
    const summary = computePerformanceSummary(3, []);
    expect(summary.winRate).toBe(0);
    expect(summary.avgWin).toBe(0);
    expect(summary.profitFactor).toBeNull();
  });
});

describe("computeEquityCurve", () => {
  it("accumulates pnl across days in chronological order", () => {
    const closed = matchClosedPositions([
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 110, tradedAt: "2026-01-02T09:00:00.000Z" }),
      makeTrade({ side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-03T09:00:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 10, price: 130, tradedAt: "2026-01-05T09:00:00.000Z" }),
    ]);
    const curve = computeEquityCurve(closed);
    expect(curve.map((p) => p.date)).toEqual(["2026-01-02", "2026-01-05"]);
    expect(curve[0].cumulativePnl).toBe(100);
    expect(curve[1].cumulativePnl).toBe(100 + 300);
  });
});

describe("computeCalendarHeatmap", () => {
  it("aggregates pnl and trade count per exit date", () => {
    const closed = matchClosedPositions([
      makeTrade({ symbol: "A", side: "BUY", quantity: 10, price: 100, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ symbol: "A", side: "SELL", quantity: 10, price: 110, tradedAt: "2026-01-02T09:00:00.000Z" }),
      makeTrade({ symbol: "B", side: "BUY", quantity: 5, price: 50, tradedAt: "2026-01-01T09:00:00.000Z" }),
      makeTrade({ symbol: "B", side: "SELL", quantity: 5, price: 40, tradedAt: "2026-01-02T09:00:00.000Z" }),
    ]);
    const heatmap = computeCalendarHeatmap(closed);
    expect(heatmap).toHaveLength(1);
    expect(heatmap[0]).toMatchObject({ date: "2026-01-02", tradeCount: 2, pnl: 100 - 50 });
  });
});
