import { TradeSegment, TradeSide } from "@stock-journal/shared";
import { FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { KiteInstrumentRaw, KiteTradeRaw } from "./kite-types";

const FNO_EXCHANGES = new Set(["NFO", "BFO", "MCX", "CDS"]);

export function mapKiteTransactionType(raw: KiteTradeRaw["transaction_type"]): TradeSide {
  return raw; // Kite's "BUY"/"SELL" already matches our TradeSide exactly.
}

/**
 * Segment classification prefers the instrument master (reliable:
 * `instrument_type` is an explicit enum) and falls back to a symbol-
 * pattern heuristic only when no instrument lookup result is available
 * (e.g. a delisted/renamed symbol no longer in the current instruments
 * dump). The fallback is intentionally conservative — if it can't
 * confidently classify, it throws rather than silently mis-tagging a
 * trade's segment, since segment feeds directly into tax classification
 * later (architecture doc's F&O turnover / speculative classification).
 */
export function classifySegment(
  raw: Pick<KiteTradeRaw, "exchange" | "product" | "tradingsymbol">,
  instrument: InstrumentInfo | null,
): TradeSegment {
  const isFnoExchange = FNO_EXCHANGES.has(raw.exchange);

  if (instrument) {
    if (instrument.instrumentType === "FUT") return "FNO_FUTURES";
    if (instrument.instrumentType === "CE" || instrument.instrumentType === "PE") return "FNO_OPTIONS";
    if (instrument.instrumentType === "EQ") {
      return raw.product === "MIS" ? "EQUITY_INTRADAY" : "EQUITY_DELIVERY";
    }
  }

  // Fallback heuristic (no instrument master entry available).
  if (isFnoExchange) {
    if (/FUT$/.test(raw.tradingsymbol)) return "FNO_FUTURES";
    if (/(CE|PE)$/.test(raw.tradingsymbol)) return "FNO_OPTIONS";
    throw new Error(
      `Cannot classify F&O segment for ${raw.tradingsymbol} on ${raw.exchange} without an instrument lookup`,
    );
  }
  return raw.product === "MIS" ? "EQUITY_INTRADAY" : "EQUITY_DELIVERY";
}

/** Kite's fill_timestamp is IST, unzoned ("2026-03-14 09:15:23"). NSE/BSE
 * only trade in IST, so this is unambiguous — but it must be interpreted
 * as IST (UTC+5:30), not parsed as if it were already UTC, or every trade
 * lands 5.5 hours off. */
export function parseKiteTimestamp(raw: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!match) throw new Error(`Unrecognized Kite timestamp format: "${raw}"`);
  const [, year, month, day, hour, minute, second] = match;
  const isoWithOffset = `${year}-${month}-${day}T${hour}:${minute}:${second}+05:30`;
  const date = new Date(isoWithOffset);
  if (Number.isNaN(date.getTime())) throw new Error(`Unparseable Kite timestamp: "${raw}"`);
  return date.toISOString();
}

export function mapKiteTrade(raw: KiteTradeRaw, instrument: InstrumentInfo | null): FetchedBrokerTrade {
  return {
    externalTradeId: raw.trade_id,
    symbol: raw.tradingsymbol,
    segment: classifySegment(raw, instrument),
    side: mapKiteTransactionType(raw.transaction_type),
    quantity: raw.quantity,
    price: raw.average_price,
    tradedAt: parseKiteTimestamp(raw.fill_timestamp),
  };
}

export function mapKiteInstrument(raw: KiteInstrumentRaw): InstrumentInfo {
  return {
    tradingSymbol: raw.tradingsymbol,
    exchange: raw.exchange,
    instrumentType: raw.instrument_type,
    lotSize: raw.lot_size,
  };
}
