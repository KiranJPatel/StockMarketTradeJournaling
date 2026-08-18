import { TradeSegment, TradeSide } from "@stock-journal/shared";
import { FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { FivePaisaScripRaw, FivePaisaTradeRaw } from "./fivepaisa-types";

const SIDE_MAP: Record<FivePaisaTradeRaw["BuySell"], TradeSide> = { B: "BUY", S: "SELL" };

export function mapFivePaisaSide(raw: FivePaisaTradeRaw["BuySell"]): TradeSide {
  return SIDE_MAP[raw];
}

/**
 * Unlike Kite/Upstox/AngelOne, there is NO fallback symbol-pattern
 * heuristic here — a 5paisa trade record only has a numeric ScripCode,
 * no readable trading symbol to pattern-match against at all. The scrip
 * (from the instrument master) is the ONLY source of segment
 * information, so this takes it as a required parameter, not
 * `InstrumentInfo | null` the way the other brokers' classifiers do.
 */
export function classifyFivePaisaSegment(scrip: Pick<FivePaisaScripRaw, "ExchType" | "CpType">): TradeSegment {
  if (scrip.ExchType === "C") return "EQUITY_DELIVERY"; // 5paisa's trade book doesn't distinguish
  // intraday vs delivery on the trade record itself the way other
  // brokers' `product` field does — see this module's class doc for the
  // broader confidence caveat on this adapter.
  if (scrip.CpType === "CE" || scrip.CpType === "PE") return "FNO_OPTIONS";
  return "FNO_FUTURES";
}

/**
 * 5paisa's ExchangeTradeTime uses ASP.NET's JSON date wire format —
 * `/Date(1710400200000)/`, a Unix-epoch-milliseconds value embedded in a
 * string. Genuinely different parsing problem from the other three
 * brokers' IST-local-time strings: this value is already an absolute
 * instant (no timezone conversion needed at all), just wrapped in an
 * unusual envelope.
 */
export function parseFivePaisaTradeTimestamp(raw: string): string {
  const match = /^\/Date\((\d+)\)\/$/.exec(raw.trim());
  if (!match) throw new Error(`Unrecognized 5paisa ExchangeTradeTime format: "${raw}"`);
  const epochMs = Number(match[1]);
  const date = new Date(epochMs);
  if (Number.isNaN(date.getTime())) throw new Error(`Unparseable 5paisa epoch value in: "${raw}"`);
  return date.toISOString();
}

export function mapFivePaisaTrade(raw: FivePaisaTradeRaw, scrip: FivePaisaScripRaw): FetchedBrokerTrade {
  return {
    externalTradeId: raw.TradeId,
    symbol: scrip.Symbol,
    segment: classifyFivePaisaSegment(scrip),
    side: mapFivePaisaSide(raw.BuySell),
    quantity: raw.Qty,
    price: raw.Rate,
    tradedAt: parseFivePaisaTradeTimestamp(raw.ExchangeTradeTime),
  };
}

export function mapFivePaisaScrip(raw: FivePaisaScripRaw): InstrumentInfo {
  return {
    tradingSymbol: raw.Symbol,
    exchange: raw.Exch,
    instrumentType: raw.CpType === "XX" ? raw.Series : raw.CpType,
    lotSize: raw.LotSize,
  };
}
