/**
 * IIFL Securities' API is built on the XTS framework (Symphony Fintech's
 * white-label API, used by several Indian brokers under their own
 * branding) — shapes below follow that framework's conventions as
 * documented publicly, not independently verified against a live IIFL
 * account (no network access here). Lower confidence than
 * Zerodha/Upstox/AngelOne, similar caveat level to 5paisa.
 */

export interface IiflSessionResponse {
  type: "success" | "error";
  description?: string;
  result?: {
    token: string;
    userID: string;
    isInvestorClient: boolean;
  };
}

/** GET /interactive/orders/trades — `ExchangeSegment` is a string
 * segment code ("NSECM" = NSE cash market, "NSEFO" = NSE F&O), and
 * `ProductType` happens to reuse Kite-like codes (CNC/MIS/NRML) — XTS
 * being a shared white-label framework across several brokers explains
 * that overlap; it's a real convention, not a shortcut taken here. */
export interface IiflTradeRaw {
  ExchangeSegment: string;
  TradingSymbol: string;
  OrderSide: "BUY" | "SELL";
  ProductType: "CNC" | "MIS" | "NRML";
  TradedQuantity: number;
  TradedPrice: number;
  // "14-Mar-2026 09:20:00" — DD-Mon-YYYY HH:mm:ss, IST implied (NSE/BSE
  // only operate in IST). A third distinct timestamp format from this
  // codebase's other three adapters (Kite: unzoned "YYYY-MM-DD HH:mm:ss";
  // Upstox: ISO-ish with separate date fallback; 5paisa: .NET epoch
  // wrapper) — each broker really does do this differently.
  ExchangeTransactTime: string;
  AppOrderID: string;
  ExchangeOrderID: string;
}

export interface IiflTradesResponse {
  type: "success" | "error";
  description?: string;
  result?: IiflTradeRaw[];
}

export interface IiflInstrumentRaw {
  TradingSymbol: string;
  ExchangeSegment: string;
  InstrumentType: string; // "EQ" | "FUTSTK" | "FUTIDX" | "OPTSTK" | "OPTIDX"
  LotSize: number;
}
