import {
  classifyAngelOneSegment,
  mapAngelOneInstrument,
  mapAngelOneTrade,
  parseAngelOneTradeTimestamp,
} from "./angelone-mapper";
import { InstrumentInfo } from "../broker-adapter";
import { AngelOneInstrumentRaw, AngelOneTradeRaw } from "./angelone-types";

describe("parseAngelOneTradeTimestamp", () => {
  it("combines a time-only filltime with the supplied trade date, as IST", () => {
    expect(parseAngelOneTradeTimestamp("09:20:11", "2026-03-14")).toBe("2026-03-14T03:50:11.000Z");
  });

  it("throws for a malformed filltime", () => {
    expect(() => parseAngelOneTradeTimestamp("9:20am", "2026-03-14")).toThrow(/Unrecognized/);
  });

  it("throws for a malformed trade date", () => {
    expect(() => parseAngelOneTradeTimestamp("09:20:11", "14-03-2026")).toThrow(/Unrecognized/);
  });
});

describe("classifyAngelOneSegment", () => {
  it("treats an empty instrumenttype as equity, using producttype to choose delivery vs intraday", () => {
    const equityInstrument: InstrumentInfo = { tradingSymbol: "TCS", exchange: "NSE", instrumentType: "", lotSize: 1 };
    expect(
      classifyAngelOneSegment({ exchange: "NSE", producttype: "DELIVERY", tradingsymbol: "TCS" }, equityInstrument),
    ).toBe("EQUITY_DELIVERY");
    expect(
      classifyAngelOneSegment({ exchange: "NSE", producttype: "INTRADAY", tradingsymbol: "TCS" }, equityInstrument),
    ).toBe("EQUITY_INTRADAY");
  });

  it("classifies FUTSTK/FUTIDX as futures and OPTSTK/OPTIDX as options", () => {
    const fut: InstrumentInfo = { tradingSymbol: "NIFTY", exchange: "NFO", instrumentType: "FUTIDX", lotSize: 50 };
    const opt: InstrumentInfo = { tradingSymbol: "NIFTY", exchange: "NFO", instrumentType: "OPTIDX", lotSize: 50 };
    expect(classifyAngelOneSegment({ exchange: "NFO", producttype: "CARRYFORWARD", tradingsymbol: "X" }, fut)).toBe("FNO_FUTURES");
    expect(classifyAngelOneSegment({ exchange: "NFO", producttype: "CARRYFORWARD", tradingsymbol: "X" }, opt)).toBe("FNO_OPTIONS");
  });

  it("falls back to symbol-pattern heuristics without an instrument lookup", () => {
    expect(
      classifyAngelOneSegment({ exchange: "NFO", producttype: "CARRYFORWARD", tradingsymbol: "NIFTY26MARFUT" }, null),
    ).toBe("FNO_FUTURES");
  });

  it("throws for an unclassifiable F&O symbol with no instrument lookup", () => {
    expect(() =>
      classifyAngelOneSegment({ exchange: "NFO", producttype: "CARRYFORWARD", tradingsymbol: "WEIRD" }, null),
    ).toThrow(/Cannot classify/);
  });
});

describe("mapAngelOneTrade", () => {
  it("parses string-typed numeric fields and combines the time+date correctly", () => {
    const raw: AngelOneTradeRaw = {
      exchange: "NSE",
      tradingsymbol: "TCS",
      symboltoken: "11536",
      transactiontype: "BUY",
      producttype: "DELIVERY",
      fillsize: "5",
      fillprice: "3800.50",
      filltime: "09:20:00",
      tradeid: "t1",
      orderid: "o1",
    };
    const instrument: InstrumentInfo = { tradingSymbol: "TCS", exchange: "NSE", instrumentType: "", lotSize: 1 };

    expect(mapAngelOneTrade(raw, "2026-03-14", instrument)).toEqual({
      externalTradeId: "t1",
      symbol: "TCS",
      segment: "EQUITY_DELIVERY",
      side: "BUY",
      quantity: 5,
      price: 3800.5,
      tradedAt: "2026-03-14T03:50:00.000Z",
    });
  });
});

describe("mapAngelOneInstrument", () => {
  it("maps fields including string-typed lot size", () => {
    const raw: AngelOneInstrumentRaw = { symbol: "TCS", name: "Tata Consultancy", exch_seg: "NSE", instrumenttype: "", lotsize: "1" };
    expect(mapAngelOneInstrument(raw)).toEqual({ tradingSymbol: "TCS", exchange: "NSE", instrumentType: "", lotSize: 1 });
  });
});
