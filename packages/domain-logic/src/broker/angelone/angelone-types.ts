/**
 * Raw shapes per Angel One SmartAPI
 * (https://smartapi.angelbroking.com/docs) as of this writing. Not
 * independently verified against a live sandbox in this environment.
 *
 * Auth is genuinely different from Zerodha/Upstox's OAuth-redirect
 * model: SmartAPI logs in with clientcode + password + a TOTP code from
 * the user's authenticator app, not an authorization code from a
 * redirect callback. See angelone-adapter.ts's exchangeAuthCode for how
 * that's reconciled with the shared BrokerAuthProvider interface (which
 * was designed around the redirect-based brokers first) — it's a real
 * seam, not something to gloss over.
 */

export interface AngelOneLoginResponse {
  status: boolean;
  message: string;
  errorcode?: string;
  data?: {
    jwtToken: string;
    refreshToken: string;
    feedToken: string;
  };
}

/** GET /rest/secure/angelbroking/order/v1/getTradeBook — like the other
 * brokers, this is a same-day trade book, not an arbitrary historical
 * range. `producttype` values: DELIVERY, INTRADAY, CARRYFORWARD (F&O),
 * MARGIN. */
export interface AngelOneTradeRaw {
  exchange: string; // "NSE" | "BSE" | "NFO" | "BFO" | ...
  tradingsymbol: string;
  symboltoken: string;
  transactiontype: "BUY" | "SELL";
  producttype: "DELIVERY" | "INTRADAY" | "CARRYFORWARD" | "MARGIN";
  fillsize: string; // numeric, but SmartAPI returns it as a string
  fillprice: string; // numeric, but SmartAPI returns it as a string
  filltime: string; // "14:30:45" — time only, no date field on the trade itself
  tradeid: string;
  orderid: string;
}

export interface AngelOneTradeBookResponse {
  status: boolean;
  message: string;
  data?: AngelOneTradeRaw[];
}

/** SmartAPI's instrument master is a single static JSON dump covering
 * every exchange (unlike Kite/Upstox's per-exchange files) — `exch_seg`
 * distinguishes NSE cash vs NFO derivatives within the one file. */
export interface AngelOneInstrumentRaw {
  symbol: string;
  name: string;
  exch_seg: string; // "NSE" | "NFO" | "BSE" | "BFO" | ...
  instrumenttype: string; // "" (equity) | "FUTSTK" | "FUTIDX" | "OPTSTK" | "OPTIDX"
  lotsize: string; // numeric, string-typed
}
