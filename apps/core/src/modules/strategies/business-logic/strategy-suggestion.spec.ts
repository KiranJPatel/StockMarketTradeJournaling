import { extractUnderlying, SuggestableTrade, suggestStrategies } from "./strategy-suggestion";

describe("extractUnderlying", () => {
  it("extracts the leading letters as the underlying", () => {
    expect(extractUnderlying("NIFTY26MAR25000CE")).toBe("NIFTY");
    expect(extractUnderlying("BANKNIFTY26MARFUT")).toBe("BANKNIFTY");
    expect(extractUnderlying("RELIANCE26MAR3000PE")).toBe("RELIANCE");
  });

  it("is case-insensitive", () => {
    expect(extractUnderlying("nifty26mar25000ce")).toBe("NIFTY");
  });

  it("throws for a symbol with no leading letters", () => {
    expect(() => extractUnderlying("123456")).toThrow(/Cannot extract/);
  });
});

let idCounter = 0;
function makeTrade(overrides: Partial<SuggestableTrade>): SuggestableTrade {
  idCounter += 1;
  return {
    id: `trade-${idCounter}`,
    symbol: "NIFTY26MAR25000CE",
    segment: "FNO_OPTIONS",
    tradedAt: "2026-03-14T09:15:00.000Z",
    ...overrides,
  };
}

describe("suggestStrategies", () => {
  it("groups two legs on the same underlying traded seconds apart", () => {
    const trades = [
      makeTrade({ id: "leg-1", symbol: "NIFTY26MAR25000CE", tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ id: "leg-2", symbol: "NIFTY26MAR25200CE", tradedAt: "2026-03-14T09:15:10.000Z" }),
    ];
    const suggestions = suggestStrategies(trades);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({ underlying: "NIFTY", tradeIds: ["leg-1", "leg-2"] });
  });

  it("does not suggest a lone trade with no nearby leg", () => {
    const trades = [makeTrade({ id: "solo", tradedAt: "2026-03-14T09:15:00.000Z" })];
    expect(suggestStrategies(trades)).toEqual([]);
  });

  it("splits into separate suggestions when the time gap exceeds the window", () => {
    const trades = [
      makeTrade({ id: "a", tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ id: "b", tradedAt: "2026-03-14T09:15:30.000Z" }), // within 5 min of a
      makeTrade({ id: "c", tradedAt: "2026-03-14T14:00:00.000Z" }), // hours later, alone
      makeTrade({ id: "d", tradedAt: "2026-03-14T14:00:20.000Z" }), // within window of c
    ];
    const suggestions = suggestStrategies(trades);
    expect(suggestions).toHaveLength(2);
    expect(suggestions[0].tradeIds).toEqual(["a", "b"]);
    expect(suggestions[1].tradeIds).toEqual(["c", "d"]);
  });

  it("does not cross-group different underlyings even if traded at the same instant", () => {
    const trades = [
      makeTrade({ id: "n1", symbol: "NIFTY26MAR25000CE", tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ id: "b1", symbol: "BANKNIFTY26MAR50000CE", tradedAt: "2026-03-14T09:15:00.000Z" }),
    ];
    expect(suggestStrategies(trades)).toEqual([]); // one trade per underlying, neither qualifies
  });

  it("excludes equity trades entirely, even ones traded alongside F&O legs", () => {
    const trades = [
      makeTrade({ id: "opt-1", segment: "FNO_OPTIONS", tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ id: "opt-2", segment: "FNO_OPTIONS", tradedAt: "2026-03-14T09:15:05.000Z" }),
      makeTrade({
        id: "eq-1",
        symbol: "NIFTY",
        segment: "EQUITY_DELIVERY",
        tradedAt: "2026-03-14T09:15:02.000Z",
      }),
    ];
    const suggestions = suggestStrategies(trades);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].tradeIds).toEqual(["opt-1", "opt-2"]);
  });

  it("respects a custom window size", () => {
    const trades = [
      makeTrade({ id: "a", tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ id: "b", tradedAt: "2026-03-14T09:16:00.000Z" }), // 60s later
    ];
    expect(suggestStrategies(trades, 30_000)).toEqual([]); // 30s window, too far apart
    expect(suggestStrategies(trades, 90_000)).toHaveLength(1); // 90s window, within range
  });

  it("chains a cluster across multiple legs, not just pairs", () => {
    const trades = [
      makeTrade({ id: "leg-1", tradedAt: "2026-03-14T09:15:00.000Z" }),
      makeTrade({ id: "leg-2", tradedAt: "2026-03-14T09:15:10.000Z" }),
      makeTrade({ id: "leg-3", tradedAt: "2026-03-14T09:15:20.000Z" }),
      makeTrade({ id: "leg-4", tradedAt: "2026-03-14T09:15:30.000Z" }),
    ];
    const suggestions = suggestStrategies(trades);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].tradeIds).toEqual(["leg-1", "leg-2", "leg-3", "leg-4"]);
  });
});
