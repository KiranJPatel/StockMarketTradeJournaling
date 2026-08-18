import { ClosedPosition } from "./pnl";
import {
  computeDayOfWeekPerformance,
  computeMonthPerformance,
  computeSegmentPerformance,
  computeTagPerformance,
} from "./deep-dive";

let idCounter = 0;
function makePosition(overrides: Partial<ClosedPosition> = {}): ClosedPosition {
  idCounter += 1;
  return {
    symbol: "INFY",
    segment: "EQUITY_DELIVERY",
    openSide: "BUY",
    quantity: 10,
    entryPrice: 100,
    exitPrice: 110,
    entryDate: "2026-03-09T04:00:00.000Z", // Monday IST session
    exitDate: "2026-03-09T04:00:00.000Z",
    fees: 0,
    pnl: 100,
    entryTradeId: `entry-${idCounter}`,
    exitTradeId: `exit-${idCounter}`,
    ...overrides,
  };
}

describe("computeSegmentPerformance", () => {
  it("buckets P&L and win rate by segment", () => {
    const positions = [
      makePosition({ segment: "EQUITY_DELIVERY", pnl: 100 }),
      makePosition({ segment: "EQUITY_DELIVERY", pnl: -50 }),
      makePosition({ segment: "FNO_OPTIONS", pnl: 200 }),
    ];
    const buckets = computeSegmentPerformance(positions);

    const equity = buckets.find((b) => b.label === "EQUITY_DELIVERY")!;
    expect(equity).toMatchObject({ totalPnl: 50, closedTrades: 2, winRate: 0.5 });

    const fno = buckets.find((b) => b.label === "FNO_OPTIONS")!;
    expect(fno).toMatchObject({ totalPnl: 200, closedTrades: 1, winRate: 1 });
  });

  it("returns an empty array for no positions", () => {
    expect(computeSegmentPerformance([])).toEqual([]);
  });
});

describe("computeDayOfWeekPerformance", () => {
  it("buckets by the UTC day-of-week of the exit date", () => {
    const positions = [
      makePosition({ exitDate: "2026-03-09T04:00:00.000Z", pnl: 100 }), // Monday
      makePosition({ exitDate: "2026-03-10T04:00:00.000Z", pnl: -30 }), // Tuesday
      makePosition({ exitDate: "2026-03-16T04:00:00.000Z", pnl: 60 }), // Monday again
    ];
    const buckets = computeDayOfWeekPerformance(positions);

    const monday = buckets.find((b) => b.label === "Monday")!;
    expect(monday).toMatchObject({ totalPnl: 160, closedTrades: 2 });

    const tuesday = buckets.find((b) => b.label === "Tuesday")!;
    expect(tuesday).toMatchObject({ totalPnl: -30, closedTrades: 1 });
  });
});

describe("computeMonthPerformance", () => {
  it("buckets by YYYY-MM of the exit date", () => {
    const positions = [
      makePosition({ exitDate: "2026-03-09T04:00:00.000Z", pnl: 100 }),
      makePosition({ exitDate: "2026-03-20T04:00:00.000Z", pnl: 50 }),
      makePosition({ exitDate: "2026-04-01T04:00:00.000Z", pnl: -20 }),
    ];
    const buckets = computeMonthPerformance(positions);
    expect(buckets.find((b) => b.label === "2026-03")).toMatchObject({ totalPnl: 150, closedTrades: 2 });
    expect(buckets.find((b) => b.label === "2026-04")).toMatchObject({ totalPnl: -20, closedTrades: 1 });
  });
});

describe("computeTagPerformance", () => {
  it("attributes a position's P&L to tags on either its entry or exit trade", () => {
    const positions = [
      makePosition({ entryTradeId: "e1", exitTradeId: "x1", pnl: 100 }),
      makePosition({ entryTradeId: "e2", exitTradeId: "x2", pnl: -40 }),
    ];
    const tagsById = new Map([
      ["e1", ["breakout"]],
      ["x1", ["target-hit"]],
      ["e2", ["breakout"]],
      ["x2", ["stop-loss"]],
    ]);

    const buckets = computeTagPerformance(positions, tagsById);
    const byTag = Object.fromEntries(buckets.map((b) => [b.tag, b]));

    expect(byTag["breakout"]).toMatchObject({ totalPnl: 60, closedTrades: 2 }); // both positions tagged breakout
    expect(byTag["target-hit"]).toMatchObject({ totalPnl: 100, closedTrades: 1 });
    expect(byTag["stop-loss"]).toMatchObject({ totalPnl: -40, closedTrades: 1 });
  });

  it("counts a position once per tag even if entry and exit share the same tag", () => {
    const positions = [makePosition({ entryTradeId: "e1", exitTradeId: "x1", pnl: 100 })];
    const tagsById = new Map([
      ["e1", ["swing"]],
      ["x1", ["swing"]], // duplicate tag across entry and exit
    ]);
    const buckets = computeTagPerformance(positions, tagsById);
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ tag: "swing", closedTrades: 1, totalPnl: 100 });
  });

  it("excludes untagged trades from every bucket", () => {
    const positions = [makePosition({ entryTradeId: "e1", exitTradeId: "x1", pnl: 100 })];
    const buckets = computeTagPerformance(positions, new Map()); // no tags known
    expect(buckets).toEqual([]);
  });

  it("sorts buckets by total P&L descending", () => {
    const positions = [
      makePosition({ entryTradeId: "e1", exitTradeId: "x1", pnl: 10 }),
      makePosition({ entryTradeId: "e2", exitTradeId: "x2", pnl: 100 }),
    ];
    const tagsById = new Map([
      ["e1", ["low"]],
      ["x1", []],
      ["e2", ["high"]],
      ["x2", []],
    ]);
    const buckets = computeTagPerformance(positions, tagsById);
    expect(buckets.map((b) => b.tag)).toEqual(["high", "low"]);
  });
});
