import { classifySegment, mapKiteInstrument, mapKiteTrade, parseKiteTimestamp } from "./kite-mapper";
import { InstrumentInfo } from "../broker-adapter";
import { KiteInstrumentRaw, KiteTradeRaw } from "./kite-types";

describe("parseKiteTimestamp", () => {
  it("interprets the unzoned timestamp as IST (UTC+5:30), not UTC", () => {
    // 09:15 IST on a normal trading-day open is 03:45 UTC.
    const iso = parseKiteTimestamp("2026-03-14 09:15:23");
    expect(iso).toBe("2026-03-14T03:45:23.000Z");
  });

  it("handles a timestamp that crosses midnight UTC", () => {
    // 02:00 IST is still the previous UTC day (20:30 UTC prior day).
    const iso = parseKiteTimestamp("2026-03-14 02:00:00");
    expect(iso).toBe("2026-03-13T20:30:00.000Z");
  });

  it("tolerates surrounding whitespace", () => {
    expect(parseKiteTimestamp("  2026-03-14 09:15:23  ")).toBe("2026-03-14T03:45:23.000Z");
  });

  it("rejects an unrecognized format instead of guessing", () => {
    expect(() => parseKiteTimestamp("14/03/2026 9:15am")).toThrow(/Unrecognized/);
  });
});

describe("classifySegment", () => {
  const equityInstrument: InstrumentInfo = {
    tradingSymbol: "RELIANCE",
    exchange: "NSE",
    instrumentType: "EQ",
    lotSize: 1,
  };
  const futuresInstrument: InstrumentInfo = {
    tradingSymbol: "NIFTY26MARFUT",
    exchange: "NFO",
    instrumentType: "FUT",
    lotSize: 50,
  };
  const optionsInstrument: InstrumentInfo = {
    tradingSymbol: "NIFTY26MAR25000CE",
    exchange: "NFO",
    instrumentType: "CE",
    lotSize: 50,
  };

  it("classifies CNC equity as delivery", () => {
    const raw = { exchange: "NSE", product: "CNC", tradingsymbol: "RELIANCE" };
    expect(classifySegment(raw, equityInstrument)).toBe("EQUITY_DELIVERY");
  });

  it("classifies MIS equity as intraday", () => {
    const raw = { exchange: "NSE", product: "MIS", tradingsymbol: "RELIANCE" };
    expect(classifySegment(raw, equityInstrument)).toBe("EQUITY_INTRADAY");
  });

  it("classifies futures via instrument lookup regardless of product code", () => {
    const raw = { exchange: "NFO", product: "NRML", tradingsymbol: "NIFTY26MARFUT" };
    expect(classifySegment(raw, futuresInstrument)).toBe("FNO_FUTURES");
  });

  it("classifies options via instrument lookup", () => {
    const raw = { exchange: "NFO", product: "NRML", tradingsymbol: "NIFTY26MAR25000CE" };
    expect(classifySegment(raw, optionsInstrument)).toBe("FNO_OPTIONS");
  });

  it("falls back to symbol-pattern heuristics when no instrument is available", () => {
    expect(
      classifySegment({ exchange: "NFO", product: "NRML", tradingsymbol: "NIFTY26MARFUT" }, null),
    ).toBe("FNO_FUTURES");
    expect(
      classifySegment({ exchange: "NFO", product: "NRML", tradingsymbol: "NIFTY26MAR25000PE" }, null),
    ).toBe("FNO_OPTIONS");
  });

  it("throws rather than mis-tagging an unclassifiable F&O symbol", () => {
    expect(() =>
      classifySegment({ exchange: "NFO", product: "NRML", tradingsymbol: "SOMETHING_WEIRD" }, null),
    ).toThrow(/Cannot classify/);
  });

  it("treats an equity-exchange trade with no instrument as delivery/intraday by product code", () => {
    expect(classifySegment({ exchange: "NSE", product: "CNC", tradingsymbol: "TCS" }, null)).toBe(
      "EQUITY_DELIVERY",
    );
  });
});

describe("mapKiteTrade", () => {
  it("maps a full raw Kite trade to our FetchedBrokerTrade shape", () => {
    const raw: KiteTradeRaw = {
      trade_id: "111222333",
      order_id: "444555666",
      exchange: "NSE",
      tradingsymbol: "INFY",
      product: "CNC",
      transaction_type: "BUY",
      quantity: 10,
      average_price: 1587.45,
      fill_timestamp: "2026-03-14 09:15:23",
    };
    const instrument: InstrumentInfo = {
      tradingSymbol: "INFY",
      exchange: "NSE",
      instrumentType: "EQ",
      lotSize: 1,
    };

    expect(mapKiteTrade(raw, instrument)).toEqual({
      externalTradeId: "111222333",
      symbol: "INFY",
      segment: "EQUITY_DELIVERY",
      side: "BUY",
      quantity: 10,
      price: 1587.45,
      tradedAt: "2026-03-14T03:45:23.000Z",
    });
  });
});

describe("mapKiteInstrument", () => {
  it("maps field names from snake_case to our camelCase shape", () => {
    const raw: KiteInstrumentRaw = {
      tradingsymbol: "RELIANCE",
      exchange: "NSE",
      instrument_type: "EQ",
      lot_size: 1,
    };
    expect(mapKiteInstrument(raw)).toEqual({
      tradingSymbol: "RELIANCE",
      exchange: "NSE",
      instrumentType: "EQ",
      lotSize: 1,
    });
  });
});
