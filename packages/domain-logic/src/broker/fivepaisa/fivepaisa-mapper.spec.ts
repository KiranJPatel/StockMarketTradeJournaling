import { classifyFivePaisaSegment, mapFivePaisaScrip, mapFivePaisaTrade, parseFivePaisaTradeTimestamp } from "./fivepaisa-mapper";
import { FivePaisaScripRaw, FivePaisaTradeRaw } from "./fivepaisa-types";

describe("parseFivePaisaTradeTimestamp", () => {
  it("extracts the epoch-ms value from the .NET JSON date wrapper", () => {
    // 1710400200000 ms since epoch = 2024-03-14T07:10:00.000Z (verified
    // independently via `node -e "new Date(1710400200000).toISOString()"`,
    // not derived from the function under test).
    expect(parseFivePaisaTradeTimestamp("/Date(1710400200000)/")).toBe("2024-03-14T07:10:00.000Z");
  });

  it("needs no timezone conversion — the epoch value is already absolute", () => {
    // Sanity-check against a known, easy epoch: 0 ms = the Unix epoch itself.
    expect(parseFivePaisaTradeTimestamp("/Date(0)/")).toBe("1970-01-01T00:00:00.000Z");
  });

  it("throws for a value not in the expected wrapper format", () => {
    expect(() => parseFivePaisaTradeTimestamp("2026-03-14T09:20:00")).toThrow(/Unrecognized/);
  });
});

describe("classifyFivePaisaSegment", () => {
  it("classifies cash (ExchType C) as equity delivery", () => {
    expect(classifyFivePaisaSegment({ ExchType: "C", CpType: "XX" })).toBe("EQUITY_DELIVERY");
  });

  it("classifies derivative CE/PE as options", () => {
    expect(classifyFivePaisaSegment({ ExchType: "D", CpType: "CE" })).toBe("FNO_OPTIONS");
    expect(classifyFivePaisaSegment({ ExchType: "D", CpType: "PE" })).toBe("FNO_OPTIONS");
  });

  it("classifies derivative XX (non-option) as futures", () => {
    expect(classifyFivePaisaSegment({ ExchType: "D", CpType: "XX" })).toBe("FNO_FUTURES");
  });
});

describe("mapFivePaisaTrade", () => {
  it("resolves the trading symbol entirely from the scrip master, not the trade record", () => {
    const raw: FivePaisaTradeRaw = {
      Exch: "N",
      ExchType: "C",
      ScripCode: 11536,
      BuySell: "B",
      Qty: 5,
      Rate: 3800.5,
      ExchangeTradeTime: "/Date(1710400200000)/",
      ExchOrderID: "o1",
      TradeId: "t1",
    };
    const scrip: FivePaisaScripRaw = {
      ScripCode: 11536,
      Symbol: "TCS",
      Exch: "N",
      ExchType: "C",
      Series: "EQ",
      CpType: "XX",
      LotSize: 1,
    };

    expect(mapFivePaisaTrade(raw, scrip)).toEqual({
      externalTradeId: "t1",
      symbol: "TCS",
      segment: "EQUITY_DELIVERY",
      side: "BUY",
      quantity: 5,
      price: 3800.5,
      tradedAt: "2024-03-14T07:10:00.000Z",
    });
  });
});

describe("mapFivePaisaScrip", () => {
  it("uses Series as instrumentType for non-option scrips, CpType for options", () => {
    const equity: FivePaisaScripRaw = { ScripCode: 1, Symbol: "TCS", Exch: "N", ExchType: "C", Series: "EQ", CpType: "XX", LotSize: 1 };
    expect(mapFivePaisaScrip(equity).instrumentType).toBe("EQ");

    const option: FivePaisaScripRaw = { ScripCode: 2, Symbol: "NIFTY", Exch: "N", ExchType: "D", Series: "OPT", CpType: "CE", LotSize: 50 };
    expect(mapFivePaisaScrip(option).instrumentType).toBe("CE");
  });
});
