/**
 * Raw shapes per Upstox API v2 (https://upstox.com/developer/api-documentation/)
 * as of this writing. Not independently verified against a live sandbox
 * in this environment — no network access to api.upstox.com here.
 */

export interface UpstoxTokenResponse {
  access_token?: string;
  extended_token?: string;
  user_id?: string;
  email?: string;
  errors?: { error_code: string; message: string }[];
}

/** GET /v2/order/trades/get-trades-for-day — like Kite, this is a
 * current-trading-day view, not an arbitrary historical range. `product`
 * uses Upstox's single-letter codes: D = delivery, I = intraday,
 * CO = cover order, MTF = margin trading facility. */
export interface UpstoxTradeRaw {
  exchange: string; // "NSE_EQ" | "NSE_FO" | "BSE_EQ" | ...
  trading_symbol: string;
  instrument_token: string;
  transaction_type: "BUY" | "SELL";
  product: "D" | "I" | "CO" | "MTF";
  quantity: number;
  average_price: number;
  trade_date: string; // "2026-03-14"
  order_id: string;
  trade_id: string;
  // Upstox's trade-for-day response doesn't include an exact fill time
  // in every response version — only the trade date. Where a
  // sub-day timestamp isn't available, the adapter uses market open
  // (09:15 IST) as a placeholder time component, flagged explicitly —
  // see upstox-mapper.ts.
  exchange_timestamp?: string; // "2026-03-14T09:20:11" — present in newer API versions
}

export interface UpstoxTradesResponse {
  status: "success" | "error";
  data?: UpstoxTradeRaw[];
  errors?: { error_code: string; message: string }[];
}

/** Upstox publishes instrument masters as static per-exchange JSON dumps
 * (not a REST lookup endpoint) — same "download once, cache, look up
 * locally" shape as Kite's /instruments, different URL/file format. */
export interface UpstoxInstrumentRaw {
  trading_symbol: string;
  exchange: string;
  instrument_type: string; // "EQ" | "FUT" | "CE" | "PE"
  lot_size: number;
}
