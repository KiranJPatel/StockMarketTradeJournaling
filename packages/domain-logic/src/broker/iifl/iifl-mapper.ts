import { TradeSegment, TradeSide } from "@stock-journal/shared";
import { FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { IiflInstrumentRaw, IiflTradeRaw } from "./iifl-types";

const MONTHS: Record<string, string> = {
  Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
  Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
};

export function mapIiflSide(raw: IiflTradeRaw["OrderSide"]): TradeSide {
  return raw;
}

export function classifyIiflSegment(
  raw: Pick<IiflTradeRaw, "ExchangeSegment" | "ProductType" | "TradingSymbol">,
  instrument: InstrumentInfo | null,
): TradeSegment {
  const isFno = raw.ExchangeSegment.endsWith("FO");

  if (instrument) {
    if (instrument.instrumentType === "FUTSTK" || instrument.instrumentType === "FUTIDX") return "FNO_FUTURES";
    if (instrument.instrumentType === "OPTSTK" || instrument.instrumentType === "OPTIDX") return "FNO_OPTIONS";
    if (instrument.instrumentType === "EQ") {
      return raw.ProductType === "MIS" ? "EQUITY_INTRADAY" : "EQUITY_DELIVERY";
    }
  }

  if (isFno) {
    if (/FUT$/.test(raw.TradingSymbol)) return "FNO_FUTURES";
    if (/(CE|PE)$/.test(raw.TradingSymbol)) return "FNO_OPTIONS";
    throw new Error(
      `Cannot classify F&O segment for ${raw.TradingSymbol} on ${raw.ExchangeSegment} without an instrument lookup`,
    );
  }
  return raw.ProductType === "MIS" ? "EQUITY_INTRADAY" : "EQUITY_DELIVERY";
}

/** "14-Mar-2026 09:20:00" (DD-Mon-YYYY HH:mm:ss), implied IST — a third
 * distinct timestamp format in this codebase's set of broker adapters
 * (see iifl-types.ts's comment on ExchangeTransactTime). */
export function parseIiflTradeTimestamp(raw: string): string {
  const match = /^(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!match) throw new Error(`Unrecognized IIFL ExchangeTransactTime format: "${raw}"`);
  const [, day, monName, year, hour, minute, second] = match;
  const month = MONTHS[monName];
  if (!month) throw new Error(`Unrecognized month abbreviation "${monName}" in: "${raw}"`);

  const paddedDay = day.padStart(2, "0");
  const date = new Date(`${year}-${month}-${paddedDay}T${hour}:${minute}:${second}+05:30`);
  if (Number.isNaN(date.getTime())) throw new Error(`Could not parse IIFL timestamp: "${raw}"`);
  return date.toISOString();
}

export function mapIiflTrade(raw: IiflTradeRaw, instrument: InstrumentInfo | null): FetchedBrokerTrade {
  return {
    externalTradeId: raw.ExchangeOrderID,
    symbol: raw.TradingSymbol,
    segment: classifyIiflSegment(raw, instrument),
    side: mapIiflSide(raw.OrderSide),
    quantity: raw.TradedQuantity,
    price: raw.TradedPrice,
    tradedAt: parseIiflTradeTimestamp(raw.ExchangeTransactTime),
  };
}

export function mapIiflInstrument(raw: IiflInstrumentRaw): InstrumentInfo {
  return {
    tradingSymbol: raw.TradingSymbol,
    exchange: raw.ExchangeSegment,
    instrumentType: raw.InstrumentType,
    lotSize: raw.LotSize,
  };
}
