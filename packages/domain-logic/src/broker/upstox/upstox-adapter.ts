import { BrokerAdapter, BrokerAuthPayload, ExchangedAuthResult, FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { mapUpstoxInstrument, mapUpstoxTrade } from "./upstox-mapper";
import { UpstoxInstrumentRaw, UpstoxTokenResponse, UpstoxTradesResponse } from "./upstox-types";

const DEFAULT_UPSTOX_BASE_URL = "https://api.upstox.com/v2";
const DEFAULT_INSTRUMENTS_URL = "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json";

export class UpstoxApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "UpstoxApiError";
  }
}

/**
 * `fetchFn` injected for testability, same pattern as ZerodhaAdapter —
 * never exercised against a live Upstox sandbox in this environment.
 * Verify against Upstox's current API docs before production use.
 */
export class UpstoxAdapter implements BrokerAdapter {
  readonly brokerName = "UPSTOX" as const;

  private instrumentCache: Map<string, InstrumentInfo> | null = null;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly redirectUri: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly baseUrl: string = DEFAULT_UPSTOX_BASE_URL,
    private readonly instrumentsUrl: string = DEFAULT_INSTRUMENTS_URL,
  ) {}

  async exchangeAuthCode(payload: BrokerAuthPayload): Promise<ExchangedAuthResult> {
    if (payload.kind !== "oauth_code") {
      throw new UpstoxApiError(
        `Upstox expects an oauth_code payload (the code from its redirect callback), got "${payload.kind}".`,
        400,
      );
    }
    const authCode = payload.code;
    const response = await this.fetchFn(`${this.baseUrl}/login/authorization/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        code: authCode,
        client_id: this.clientId,
        client_secret: this.clientSecret,
        redirect_uri: this.redirectUri,
        grant_type: "authorization_code",
      }),
    });

    const body = (await response.json()) as UpstoxTokenResponse;
    if (!response.ok || !body.access_token) {
      throw new UpstoxApiError(body.errors?.[0]?.message ?? "Upstox auth exchange failed", response.status);
    }

    return {
      accessToken: body.access_token,
      externalUserId: body.user_id ?? body.email ?? "unknown",
    };
  }

  async fetchTrades(accessToken: string, window: { from: Date; to: Date }): Promise<FetchedBrokerTrade[]> {
    const response = await this.fetchFn(`${this.baseUrl}/order/trades/get-trades-for-day`, {
      method: "GET",
      headers: this.authHeaders(accessToken),
    });

    const body = (await response.json()) as UpstoxTradesResponse;
    if (!response.ok || body.status !== "success" || !body.data) {
      throw new UpstoxApiError(body.errors?.[0]?.message ?? "Failed to fetch trades from Upstox", response.status);
    }

    const uniqueSymbols = [...new Set(body.data.map((t) => t.trading_symbol))];
    const instruments = await Promise.all(
      uniqueSymbols.map((symbol) => this.lookupInstrument(accessToken, symbol)),
    );
    const instrumentBySymbol = new Map(uniqueSymbols.map((symbol, i) => [symbol, instruments[i]]));

    return body.data
      .map((raw) => mapUpstoxTrade(raw, instrumentBySymbol.get(raw.trading_symbol) ?? null))
      .filter((trade) => {
        const tradedAt = new Date(trade.tradedAt).getTime();
        return tradedAt >= window.from.getTime() && tradedAt <= window.to.getTime();
      });
  }

  async lookupInstrument(_accessToken: string, tradingSymbol: string): Promise<InstrumentInfo | null> {
    if (!this.instrumentCache) {
      this.instrumentCache = await this.loadInstrumentCache();
    }
    return this.instrumentCache.get(tradingSymbol) ?? null;
  }

  /** Upstox publishes instrument masters as static per-exchange JSON
   * files rather than an authenticated REST endpoint — this fetches the
   * NSE dump specifically (the exchange this app cares about); a
   * broader integration might need to fetch multiple exchange files and
   * merge them. */
  private async loadInstrumentCache(): Promise<Map<string, InstrumentInfo>> {
    const response = await this.fetchFn(this.instrumentsUrl);
    if (!response.ok) {
      throw new UpstoxApiError("Failed to fetch Upstox instrument master", response.status);
    }
    const rows = (await response.json()) as UpstoxInstrumentRaw[];

    const cache = new Map<string, InstrumentInfo>();
    for (const row of rows) {
      cache.set(row.trading_symbol, mapUpstoxInstrument(row));
    }
    return cache;
  }

  private authHeaders(accessToken: string): Record<string, string> {
    return { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
  }
}
