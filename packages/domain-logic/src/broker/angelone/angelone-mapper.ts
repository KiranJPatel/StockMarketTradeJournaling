import { TradeSegment, TradeSide } from "@stock-journal/shared";
import { FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { AngelOneInstrumentRaw, AngelOneTradeRaw } from "./angelone-types";

export function mapAngelOneTransactionType(raw: AngelOneTradeRaw["transactiontype"]): TradeSide {
  return raw;
}

/**
 * Angel One marks plain equity with an EMPTY `instrumenttype` string
 * (not "EQ" like Kite/Upstox) — genuinely different vocabulary, not a
 * renamed field. `producttype` distinguishes delivery vs intraday for
 * equity; CARRYFORWARD/MARGIN both mean F&O held overnight, which this
 * app's segment model doesn't further distinguish from same-day F&O
 * (both map to the FUTSTK/FUTIDX/OPTSTK/OPTIDX instrument-type check
 * below regardless of producttype, since F&O segment here is about
 * futures-vs-options, not holding period).
 */
export function classifyAngelOneSegment(
  raw: Pick<AngelOneTradeRaw, "exchange" | "producttype" | "tradingsymbol">,
  instrument: InstrumentInfo | null,
): TradeSegment {
  if (instrument) {
    if (instrument.instrumentType === "FUTSTK" || instrument.instrumentType === "FUTIDX") {
      return "FNO_FUTURES";
    }
    if (instrument.instrumentType === "OPTSTK" || instrument.instrumentType === "OPTIDX") {
      return "FNO_OPTIONS";
    }
    // Empty instrumenttype (or anything else unrecognized) falls through
    // to the equity delivery/intraday check below.
  }

  const isFnoExchange = raw.exchange === "NFO" || raw.exchange === "BFO";
  if (isFnoExchange) {
    if (/FUT$/.test(raw.tradingsymbol)) return "FNO_FUTURES";
    if (/(CE|PE)$/.test(raw.tradingsymbol)) return "FNO_OPTIONS";
    throw new Error(
      `Cannot classify F&O segment for ${raw.tradingsymbol} on ${raw.exchange} without an instrument lookup`,
    );
  }

  return raw.producttype === "INTRADAY" ? "EQUITY_INTRADAY" : "EQUITY_DELIVERY";
}

/**
 * SmartAPI's trade book gives a time-of-day (`filltime`, "14:30:45")
 * with NO date field on the trade record itself — `tradeDate` (the date
 * this trade book request was made for) has to come from the caller,
 * which is why this function takes it as a parameter instead of
 * defaulting to "today" internally (that would make it wall-clock-
 * dependent and untestable deterministically).
 */
export function parseAngelOneTradeTimestamp(filltime: string, tradeDate: string): string {
  const timeMatch = /^(\d{2}):(\d{2}):(\d{2})$/.exec(filltime.trim());
  if (!timeMatch) throw new Error(`Unrecognized Angel One filltime format: "${filltime}"`);
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(tradeDate.trim());
  if (!dateMatch) throw new Error(`Unrecognized trade date format: "${tradeDate}"`);

  const [, hour, minute, second] = timeMatch;
  const [, year, month, day] = dateMatch;
  const date = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}+05:30`);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Could not combine filltime "${filltime}" with date "${tradeDate}"`);
  }
  return date.toISOString();
}

export function mapAngelOneTrade(
  raw: AngelOneTradeRaw,
  tradeDate: string,
  instrument: InstrumentInfo | null,
): FetchedBrokerTrade {
  return {
    externalTradeId: raw.tradeid,
    symbol: raw.tradingsymbol,
    segment: classifyAngelOneSegment(raw, instrument),
    side: mapAngelOneTransactionType(raw.transactiontype),
    quantity: Number(raw.fillsize),
    price: Number(raw.fillprice),
    tradedAt: parseAngelOneTradeTimestamp(raw.filltime, tradeDate),
  };
}

export function mapAngelOneInstrument(raw: AngelOneInstrumentRaw): InstrumentInfo {
  return {
    tradingSymbol: raw.symbol,
    exchange: raw.exch_seg,
    instrumentType: raw.instrumenttype,
    lotSize: Number(raw.lotsize),
  };
}
