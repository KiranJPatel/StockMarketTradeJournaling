import { classifyUpstoxSegment, mapUpstoxInstrument, mapUpstoxTrade, parseUpstoxTradeTimestamp } from "./upstox-mapper";
import { InstrumentInfo } from "../broker-adapter";
import { UpstoxInstrumentRaw, UpstoxTradeRaw } from "./upstox-types";

describe("parseUpstoxTradeTimestamp", () => {
  it("uses exchange_timestamp when present, interpreted as IST", () => {
    const iso = parseUpstoxTradeTimestamp({
      trade_date: "2026-03-14",
      exchange_timestamp: "2026-03-14T09:20:11",
    });
    expect(iso).toBe("2026-03-14T03:50:11.000Z");
  });

  it("falls back to market-open time on trade_date when exchange_timestamp is absent", () => {
    const iso = parseUpstoxTradeTimestamp({ trade_date: "2026-03-14" });
    expect(iso).toBe("2026-03-14T03:45:00.000Z"); // 09:15 IST
  });

  it("throws for an unrecognized trade_date format", () => {
    expect(() => parseUpstoxTradeTimestamp({ trade_date: "14/03/2026" })).toThrow(/Unrecognized/);
  });
});

describe("classifyUpstoxSegment", () => {
  const equityInstrument: InstrumentInfo = {
    tradingSymbol: "RELIANCE",
    exchange: "NSE_EQ",
    instrumentType: "EQ",
    lotSize: 1,
  };
  const futuresInstrument: InstrumentInfo = {
    tradingSymbol: "NIFTY26MARFUT",
    exchange: "NSE_FO",
    instrumentType: "FUT",
    lotSize: 50,
  };

  it("classifies delivery (product D) vs intraday (product I)", () => {
    const eqRaw = { exchange: "NSE_EQ", trading_symbol: "RELIANCE" };
    expect(classifyUpstoxSegment({ ...eqRaw, product: "D" }, equityInstrument)).toBe("EQUITY_DELIVERY");
    expect(classifyUpstoxSegment({ ...eqRaw, product: "I" }, equityInstrument)).toBe("EQUITY_INTRADAY");
  });

  it("classifies futures via instrument lookup on an _FO exchange", () => {
    expect(
      classifyUpstoxSegment(
        { exchange: "NSE_FO", product: "D", trading_symbol: "NIFTY26MARFUT" },
        futuresInstrument,
      ),
    ).toBe("FNO_FUTURES");
  });

  it("falls back to symbol-pattern heuristics without an instrument lookup", () => {
    expect(
      classifyUpstoxSegment({ exchange: "NSE_FO", product: "D", trading_symbol: "NIFTY26MARFUT" }, null),
    ).toBe("FNO_FUTURES");
    expect(
      classifyUpstoxSegment({ exchange: "NSE_FO", product: "D", trading_symbol: "NIFTY26MAR25000PE" }, null),
    ).toBe("FNO_OPTIONS");
  });

  it("throws for an unclassifiable F&O symbol with no instrument lookup", () => {
    expect(() =>
      classifyUpstoxSegment({ exchange: "NSE_FO", product: "D", trading_symbol: "WEIRD123" }, null),
    ).toThrow(/Cannot classify/);
  });
});

describe("mapUpstoxTrade", () => {
  it("maps a full raw trade including the IST timestamp conversion", () => {
    const raw: UpstoxTradeRaw = {
      exchange: "NSE_EQ",
      trading_symbol: "TCS",
      instrument_token: "NSE_EQ|INE467B01029",
      transaction_type: "SELL",
      product: "D",
      quantity: 5,
      average_price: 3800.5,
      trade_date: "2026-03-14",
      order_id: "o1",
      trade_id: "t1",
      exchange_timestamp: "2026-03-14T10:00:00",
    };
    const instrument: InstrumentInfo = { tradingSymbol: "TCS", exchange: "NSE_EQ", instrumentType: "EQ", lotSize: 1 };

    expect(mapUpstoxTrade(raw, instrument)).toEqual({
      externalTradeId: "t1",
      symbol: "TCS",
      segment: "EQUITY_DELIVERY",
      side: "SELL",
      quantity: 5,
      price: 3800.5,
      tradedAt: "2026-03-14T04:30:00.000Z",
    });
  });
});

describe("mapUpstoxInstrument", () => {
  it("maps snake_case fields to our camelCase shape", () => {
    const raw: UpstoxInstrumentRaw = {
      trading_symbol: "INFY",
      exchange: "NSE_EQ",
      instrument_type: "EQ",
      lot_size: 1,
    };
    expect(mapUpstoxInstrument(raw)).toEqual({
      tradingSymbol: "INFY",
      exchange: "NSE_EQ",
      instrumentType: "EQ",
      lotSize: 1,
    });
  });
});
