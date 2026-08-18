import { TradeSegment, TradeSide } from "@stock-journal/shared";
import { FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { UpstoxInstrumentRaw, UpstoxTradeRaw } from "./upstox-types";

const FNO_EXCHANGE_SUFFIX = "_FO";

export function mapUpstoxTransactionType(raw: UpstoxTradeRaw["transaction_type"]): TradeSide {
  return raw;
}

/** Upstox's product codes are single letters, unlike Kite's three-letter
 * codes (CNC/MIS/NRML) — genuinely different vocabulary to map, not
 * just a renamed field. */
export function classifyUpstoxSegment(
  raw: Pick<UpstoxTradeRaw, "exchange" | "product" | "trading_symbol">,
  instrument: InstrumentInfo | null,
): TradeSegment {
  const isFno = raw.exchange.endsWith(FNO_EXCHANGE_SUFFIX);

  if (instrument) {
    if (instrument.instrumentType === "FUT") return "FNO_FUTURES";
    if (instrument.instrumentType === "CE" || instrument.instrumentType === "PE") return "FNO_OPTIONS";
    if (instrument.instrumentType === "EQ") {
      return raw.product === "I" ? "EQUITY_INTRADAY" : "EQUITY_DELIVERY";
    }
  }

  if (isFno) {
    if (/FUT$/.test(raw.trading_symbol)) return "FNO_FUTURES";
    if (/(CE|PE)$/.test(raw.trading_symbol)) return "FNO_OPTIONS";
    throw new Error(
      `Cannot classify F&O segment for ${raw.trading_symbol} on ${raw.exchange} without an instrument lookup`,
    );
  }
  return raw.product === "I" ? "EQUITY_INTRADAY" : "EQUITY_DELIVERY";
}

/**
 * Upstox's get-trades-for-day response only reliably includes a
 * date (`trade_date`), not a precise fill time, in every API version —
 * `exchange_timestamp` is used when present (parsed as IST, same
 * reasoning as Kite's timestamp), and falls back to NSE market open
 * (09:15:00 IST) on that date when it's absent. That fallback is a real,
 * documented precision loss — same-day trade ORDERING within our FIFO
 * matcher could come out wrong if two trades on the same symbol, same
 * day, lack exchange_timestamp and get the same placeholder time. Worth
 * fixing (e.g. by falling back to order_id ordering as a tiebreaker)
 * before this adapter is relied on for accurate same-day FIFO matching.
 */
export function parseUpstoxTradeTimestamp(raw: Pick<UpstoxTradeRaw, "trade_date" | "exchange_timestamp">): string {
  if (raw.exchange_timestamp) {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(raw.exchange_timestamp.trim());
    if (match) {
      const [, year, month, day, hour, minute, second] = match;
      const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}+05:30`);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
  }

  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trade_date.trim());
  if (!dateMatch) throw new Error(`Unrecognized Upstox trade_date format: "${raw.trade_date}"`);
  const [, year, month, day] = dateMatch;
  const marketOpen = new Date(`${year}-${month}-${day}T09:15:00+05:30`);
  return marketOpen.toISOString();
}

export function mapUpstoxTrade(raw: UpstoxTradeRaw, instrument: InstrumentInfo | null): FetchedBrokerTrade {
  return {
    externalTradeId: raw.trade_id,
    symbol: raw.trading_symbol,
    segment: classifyUpstoxSegment(raw, instrument),
    side: mapUpstoxTransactionType(raw.transaction_type),
    quantity: raw.quantity,
    price: raw.average_price,
    tradedAt: parseUpstoxTradeTimestamp(raw),
  };
}

export function mapUpstoxInstrument(raw: UpstoxInstrumentRaw): InstrumentInfo {
  return {
    tradingSymbol: raw.trading_symbol,
    exchange: raw.exchange,
    instrumentType: raw.instrument_type,
    lotSize: raw.lot_size,
  };
}
