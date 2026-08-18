import { BrokerName, TradeSegment, TradeSide } from "@stock-journal/shared";

export interface ExchangedAuthResult {
  accessToken: string;
  refreshToken?: string;
  /** The broker's own client/user ID — display-only, never a secret. */
  externalUserId: string;
}

/**
 * A properly-typed replacement for what used to be a single opaque
 * `authCode: string` parameter on `exchangeAuthCode` — see this
 * codebase's own build notes for why. That shape fit the two
 * OAuth-redirect brokers (Zerodha, Upstox: one code in, a token out)
 * but Angel One and 5paisa authenticate with a clientcode/password/live
 * TOTP triple, and IIFL with a single secret key that isn't really an
 * "auth code" at all — three different adapters ended up either
 * JSON-encoding a struct into that one string (Angel One, 5paisa, with
 * a runtime `JSON.parse` and a thrown error if the caller got the shape
 * wrong) or just renaming the parameter to something more honest but
 * still type-incompatible with what the shared interface promised
 * (IIFL). A discriminated union lets each adapter accept exactly the
 * shape it needs, TYPE-CHECKED at the call site — BrokerService.buildAuthCode
 * (apps/core) now returns one of these variants instead of a string it
 * has to hope each adapter parses correctly, and passing the wrong
 * variant to an adapter is a compile error, not a runtime one.
 */
export type BrokerAuthPayload =
  | { kind: "oauth_code"; code: string }
  | { kind: "totp_login"; clientCode: string; password: string; totp: string }
  | { kind: "secret_key"; secretKey: string };

export interface FetchedBrokerTrade {
  externalTradeId: string;
  symbol: string;
  segment: TradeSegment;
  side: TradeSide;
  quantity: number;
  price: number;
  tradedAt: string; // ISO 8601
}

export interface InstrumentInfo {
  tradingSymbol: string;
  exchange: string;
  /** Broker-native instrument type string (e.g. Kite's "EQ" | "FUT" | "CE" | "PE"). */
  instrumentType: string;
  lotSize: number;
}

/**
 * One adapter class per broker implements all three facets (architecture
 * doc §19/§22: "Zerodha AuthProvider/TradeFetcher/InstrumentLookup
 * adapter"). Split into three interfaces here anyway so a future broker
 * that, say, doesn't need a separate auth exchange step (some use plain
 * API keys) can still implement TradeFetcher + InstrumentLookup without
 * a dummy AuthProvider.
 */
export interface BrokerAuthProvider {
  exchangeAuthCode(payload: BrokerAuthPayload): Promise<ExchangedAuthResult>;
}

export interface BrokerTradeFetcher {
  fetchTrades(accessToken: string, window: { from: Date; to: Date }): Promise<FetchedBrokerTrade[]>;
}

export interface BrokerInstrumentLookup {
  lookupInstrument(accessToken: string, tradingSymbol: string): Promise<InstrumentInfo | null>;
}

export interface BrokerAdapter extends BrokerAuthProvider, BrokerTradeFetcher, BrokerInstrumentLookup {
  readonly brokerName: BrokerName;
}
