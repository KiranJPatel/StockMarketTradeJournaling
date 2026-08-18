import { classifyIiflSegment, mapIiflInstrument, mapIiflTrade, parseIiflTradeTimestamp } from "./iifl-mapper";
import { InstrumentInfo } from "../broker-adapter";
import { IiflInstrumentRaw, IiflTradeRaw } from "./iifl-types";

describe("parseIiflTradeTimestamp", () => {
  it("parses DD-Mon-YYYY HH:mm:ss as IST", () => {
    expect(parseIiflTradeTimestamp("14-Mar-2026 09:20:00")).toBe("2026-03-14T03:50:00.000Z");
  });

  it("handles a single-digit day without a leading zero", () => {
    expect(parseIiflTradeTimestamp("5-Jan-2026 10:00:00")).toBe("2026-01-05T04:30:00.000Z");
  });

  it("throws for an unrecognized format", () => {
    expect(() => parseIiflTradeTimestamp("2026-03-14 09:20:00")).toThrow(/Unrecognized/);
  });

  it("throws for an unrecognized month abbreviation", () => {
    expect(() => parseIiflTradeTimestamp("14-Xyz-2026 09:20:00")).toThrow(/Unrecognized month/);
  });
});

describe("classifyIiflSegment", () => {
  const equityInstrument: InstrumentInfo = { tradingSymbol: "TCS", exchange: "NSECM", instrumentType: "EQ", lotSize: 1 };
  const futuresInstrument: InstrumentInfo = { tradingSymbol: "NIFTY", exchange: "NSEFO", instrumentType: "FUTIDX", lotSize: 50 };

  it("classifies CNC/MIS product types for equity", () => {
    const raw = { ExchangeSegment: "NSECM", TradingSymbol: "TCS" };
    expect(classifyIiflSegment({ ...raw, ProductType: "CNC" }, equityInstrument)).toBe("EQUITY_DELIVERY");
    expect(classifyIiflSegment({ ...raw, ProductType: "MIS" }, equityInstrument)).toBe("EQUITY_INTRADAY");
  });

  it("classifies futures via instrument lookup on an FO-suffixed segment", () => {
    expect(
      classifyIiflSegment({ ExchangeSegment: "NSEFO", ProductType: "NRML", TradingSymbol: "NIFTY26MARFUT" }, futuresInstrument),
    ).toBe("FNO_FUTURES");
  });

  it("falls back to symbol-pattern heuristics without an instrument lookup", () => {
    expect(
      classifyIiflSegment({ ExchangeSegment: "NSEFO", ProductType: "NRML", TradingSymbol: "NIFTY26MAR25000CE" }, null),
    ).toBe("FNO_OPTIONS");
  });
});

describe("mapIiflTrade", () => {
  it("maps a full raw trade", () => {
    const raw: IiflTradeRaw = {
      ExchangeSegment: "NSECM",
      TradingSymbol: "TCS",
      OrderSide: "SELL",
      ProductType: "CNC",
      TradedQuantity: 5,
      TradedPrice: 3800.5,
      ExchangeTransactTime: "14-Mar-2026 10:00:00",
      AppOrderID: "a1",
      ExchangeOrderID: "e1",
    };
    const instrument: InstrumentInfo = { tradingSymbol: "TCS", exchange: "NSECM", instrumentType: "EQ", lotSize: 1 };

    expect(mapIiflTrade(raw, instrument)).toEqual({
      externalTradeId: "e1",
      symbol: "TCS",
      segment: "EQUITY_DELIVERY",
      side: "SELL",
      quantity: 5,
      price: 3800.5,
      tradedAt: "2026-03-14T04:30:00.000Z",
    });
  });
});

describe("mapIiflInstrument", () => {
  it("maps PascalCase fields to our camelCase shape", () => {
    const raw: IiflInstrumentRaw = { TradingSymbol: "TCS", ExchangeSegment: "NSECM", InstrumentType: "EQ", LotSize: 1 };
    expect(mapIiflInstrument(raw)).toEqual({ tradingSymbol: "TCS", exchange: "NSECM", instrumentType: "EQ", lotSize: 1 });
  });
});
