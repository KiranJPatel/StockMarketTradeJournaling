/**
 * Raw shapes as documented by Kite Connect (Zerodha) v3, as of this
 * writing. Not independently verified against a live sandbox in this
 * environment (no network access to api.kite.trade here) — Kite's API
 * has been stable for years, but confirm against
 * https://kite.trade/docs/connect/v3/ before relying on this in
 * production, particularly the trade/order field names.
 */

export interface KiteSessionTokenResponse {
  status: "success" | "error";
  data?: {
    access_token: string;
    refresh_token?: string;
    user_id: string;
  };
  message?: string;
}

/** GET /trades — the day's executed fills. Kite Connect's standard API
 * does not expose a bulk historical-trades endpoint beyond the current
 * trading session; a real backfill needs either per-day polling since
 * connection time or the user importing older history via Phase 1's CSV
 * import (broker contract-note exports), which is a legitimate reason
 * those two features exist side by side rather than CSV import being
 * made obsolete by broker sync. */
export interface KiteTradeRaw {
  trade_id: string;
  order_id: string;
  exchange: string; // "NSE" | "BSE" | "NFO" | "BFO" | "MCX" | ...
  tradingsymbol: string;
  product: string; // "CNC" | "MIS" | "NRML" | "CO"
  transaction_type: "BUY" | "SELL";
  quantity: number;
  average_price: number;
  fill_timestamp: string; // "2026-03-14 09:15:23"
}

export interface KiteTradesResponse {
  status: "success" | "error";
  data?: KiteTradeRaw[];
  message?: string;
}

/** From the instruments master dump (GET /instruments), used for
 * InstrumentLookup. `instrument_type` is what lets the mapper
 * distinguish equity vs. futures vs. options reliably instead of
 * guessing from the trading symbol string. */
export interface KiteInstrumentRaw {
  tradingsymbol: string;
  exchange: string;
  instrument_type: string; // "EQ" | "FUT" | "CE" | "PE"
  lot_size: number;
}
