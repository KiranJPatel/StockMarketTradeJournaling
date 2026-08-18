import { Trade } from "@stock-journal/shared";
import { computeStrategyPnl } from "./strategy-pnl";

let idCounter = 0;
function makeTrade(overrides: Partial<Trade>): Trade {
  idCounter += 1;
  return {
    id: `trade-${idCounter}`,
    userId: "user-1",
    symbol: "NIFTY26MAR25000CE",
    segment: "FNO_OPTIONS",
    side: "BUY",
    quantity: 50,
    price: 200,
    fees: 0,
    tradedAt: "2026-03-14T09:15:00.000Z",
    source: "MANUAL",
    externalTradeId: null,
    brokerConnectionId: null,
    notes: null,
    tags: [],
    createdAt: "2026-03-14T09:15:00.000Z",
    updatedAt: "2026-03-14T09:15:00.000Z",
    ...overrides,
  };
}

describe("computeStrategyPnl", () => {
  it("sums realized P&L across both legs of a fully-closed spread", () => {
    const legs = [
      // Leg 1: bought 25000CE, later sold for profit
      makeTrade({ symbol: "NIFTY26MAR25000CE", side: "BUY", quantity: 50, price: 200, tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ symbol: "NIFTY26MAR25000CE", side: "SELL", quantity: 50, price: 250, tradedAt: "2026-03-20T09:15:00.000Z" }),
      // Leg 2: sold 25200CE, later bought back for profit
      makeTrade({ symbol: "NIFTY26MAR25200CE", side: "SELL", quantity: 50, price: 100, tradedAt: "2026-03-14T09:15:10.000Z" }),
      makeTrade({ symbol: "NIFTY26MAR25200CE", side: "BUY", quantity: 50, price: 60, tradedAt: "2026-03-20T09:15:10.000Z" }),
    ];

    const summary = computeStrategyPnl(legs);
    // Leg 1: (250-200)*50 = 2500. Leg 2: (100-60)*50 = 2000. Total 4500.
    expect(summary.realizedPnl).toBe(4500);
    expect(summary.closedLegs).toBe(2);
    expect(summary.openLegCount).toBe(0);
  });

  it("reports an open leg count for a partially-closed strategy (regression: an earlier version undercounted this)", () => {
    const legs = [
      // Leg 1 fully closed.
      makeTrade({ symbol: "NIFTY26MAR25000CE", side: "BUY", quantity: 50, price: 200, tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ symbol: "NIFTY26MAR25000CE", side: "SELL", quantity: 50, price: 250, tradedAt: "2026-03-20T09:15:00.000Z" }),
      // Leg 2 still fully open — no closing trade at all.
      makeTrade({ symbol: "NIFTY26MAR25200CE", side: "SELL", quantity: 50, price: 100, tradedAt: "2026-03-14T09:15:10.000Z" }),
    ];

    const summary = computeStrategyPnl(legs);
    expect(summary.closedLegs).toBe(1);
    expect(summary.openLegCount).toBe(1);
    expect(summary.realizedPnl).toBe(2500); // only leg 1's realized P&L
  });

  it("detects a PARTIAL close within a single symbol as still open (the specific case the bug missed)", () => {
    const legs = [
      makeTrade({ side: "BUY", quantity: 100, price: 200, tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 60, price: 250, tradedAt: "2026-03-20T09:15:00.000Z" }), // only 60 of 100 closed
    ];

    const summary = computeStrategyPnl(legs);
    expect(summary.closedLegs).toBe(1); // one closed position of qty 60
    expect(summary.openLegCount).toBe(1); // remaining 40 still open
  });

  it("returns zeros for a strategy with no closed legs yet", () => {
    const legs = [makeTrade({ side: "BUY", quantity: 50, price: 200 })];
    const summary = computeStrategyPnl(legs);
    expect(summary).toEqual({ realizedPnl: 0, realizedFees: 0, closedLegs: 0, openLegCount: 1 });
  });

  it("sums fees across closed legs", () => {
    const legs = [
      makeTrade({ side: "BUY", quantity: 50, price: 200, fees: 10, tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ side: "SELL", quantity: 50, price: 250, fees: 12, tradedAt: "2026-03-20T09:15:00.000Z" }),
    ];
    expect(computeStrategyPnl(legs).realizedFees).toBe(22);
  });
});
