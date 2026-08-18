/**
 * Raw shapes per 5paisa's OpenAPI as of this writing. Lower confidence
 * than the other three brokers' type files in this codebase — 5paisa's
 * public API documentation was less consistently structured in what
 * this was written from, and none of it is verified against a live
 * account (no network access to 5paisa here). Treat this as a starting
 * scaffold to verify against current docs before real use, more so than
 * the other adapters.
 *
 * The one thing genuinely distinctive and worth preserving regardless of
 * exact field-name accuracy: 5paisa's trade book identifies the
 * instrument by a numeric `ScripCode`, NOT a readable trading symbol —
 * unlike every other broker in this codebase, there's no fallback
 * symbol-pattern heuristic possible here (see fivepaisa-mapper.ts);
 * instrument lookup is mandatory, not best-effort.
 */

export interface FivePaisaLoginResponse {
  body: {
    Status: number; // 0 = success
    Message: string;
    AccessToken?: string;
    ClientCode?: string;
  };
}

export interface FivePaisaTradeRaw {
  Exch: "N" | "B"; // NSE | BSE
  ExchType: "C" | "D"; // Cash | Derivative
  ScripCode: number;
  BuySell: "B" | "S";
  Qty: number;
  Rate: number;
  ExchangeTradeTime: string; // "/Date(1710400200000)/" — .NET JSON date format
  ExchOrderID: string;
  TradeId: string;
}

export interface FivePaisaTradeBookResponse {
  body: {
    Status: number;
    Message: string;
    TradeBookDetail?: FivePaisaTradeRaw[];
  };
}

/** Scrip master maps a numeric code to the actual tradable instrument.
 * `CpType` distinguishes call/put ("CE"/"PE"/"XX" for non-options). */
export interface FivePaisaScripRaw {
  ScripCode: number;
  Symbol: string;
  Exch: "N" | "B";
  ExchType: "C" | "D";
  Series: string; // "EQ" for cash equity; futures/options encode type differently
  CpType: "CE" | "PE" | "XX";
  LotSize: number;
}
