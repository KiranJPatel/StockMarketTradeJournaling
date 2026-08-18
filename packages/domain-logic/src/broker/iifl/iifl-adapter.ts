import { BrokerAdapter, BrokerAuthPayload, ExchangedAuthResult, FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { mapIiflInstrument, mapIiflTrade } from "./iifl-mapper";
import { IiflInstrumentRaw, IiflSessionResponse, IiflTradesResponse } from "./iifl-types";

const DEFAULT_BASE_URL = "https://ttblaze.iifl.com";
const DEFAULT_INSTRUMENTS_URL = "https://ttblaze.iifl.com/instruments/master";

export class IiflApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "IiflApiError";
  }
}

/**
 * XTS-framework auth uses an appKey + secretKey pair exchanged for a
 * session token — this is exactly `BrokerAuthPayload`'s `secret_key`
 * variant (see that type's own doc comment). Confidence caveat: same
 * tier as 5paisa (XTS's public docs vary by broker deployment; not
 * verified against IIFL's specific instance here).
 */
export class IiflAdapter implements BrokerAdapter {
  readonly brokerName = "IIFL" as const;

  private instrumentCache: Map<string, InstrumentInfo> | null = null;

  constructor(
    private readonly appKey: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly baseUrl: string = DEFAULT_BASE_URL,
    private readonly instrumentsUrl: string = DEFAULT_INSTRUMENTS_URL,
  ) {}

  async exchangeAuthCode(payload: BrokerAuthPayload): Promise<ExchangedAuthResult> {
    if (payload.kind !== "secret_key") {
      throw new IiflApiError(`IIFL expects a secret_key payload, got "${payload.kind}".`, 400);
    }
    const secretKey = payload.secretKey;

    const response = await this.fetchFn(`${this.baseUrl}/interactive/user/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appKey: this.appKey, secretKey, source: "WebAPI" }),
    });

    const body = (await response.json()) as IiflSessionResponse;
    if (!response.ok || body.type !== "success" || !body.result) {
      throw new IiflApiError(body.description ?? "IIFL session creation failed", response.status);
    }

    return { accessToken: body.result.token, externalUserId: body.result.userID };
  }

  async fetchTrades(accessToken: string, window: { from: Date; to: Date }): Promise<FetchedBrokerTrade[]> {
    const response = await this.fetchFn(`${this.baseUrl}/interactive/orders/trades`, {
      method: "GET",
      headers: this.authHeaders(accessToken),
    });

    const body = (await response.json()) as IiflTradesResponse;
    if (!response.ok || body.type !== "success" || !body.result) {
      throw new IiflApiError(body.description ?? "Failed to fetch trades from IIFL", response.status);
    }

    const uniqueSymbols = [...new Set(body.result.map((t) => t.TradingSymbol))];
    const instruments = await Promise.all(
      uniqueSymbols.map((symbol) => this.lookupInstrument(accessToken, symbol)),
    );
    const instrumentBySymbol = new Map(uniqueSymbols.map((symbol, i) => [symbol, instruments[i]]));

    return body.result
      .map((raw) => mapIiflTrade(raw, instrumentBySymbol.get(raw.TradingSymbol) ?? null))
      .filter((trade) => {
        const tradedAt = new Date(trade.tradedAt).getTime();
        return tradedAt >= window.from.getTime() && tradedAt <= window.to.getTime();
      });
  }

  async lookupInstrument(_accessToken: string, tradingSymbol: string): Promise<InstrumentInfo | null> {
    if (!this.instrumentCache) this.instrumentCache = await this.loadInstrumentCache();
    return this.instrumentCache.get(tradingSymbol) ?? null;
  }

  private async loadInstrumentCache(): Promise<Map<string, InstrumentInfo>> {
    const response = await this.fetchFn(this.instrumentsUrl);
    if (!response.ok) throw new IiflApiError("Failed to fetch IIFL instrument master", response.status);
    const rows = (await response.json()) as IiflInstrumentRaw[];
    const cache = new Map<string, InstrumentInfo>();
    for (const row of rows) cache.set(row.TradingSymbol, mapIiflInstrument(row));
    return cache;
  }

  private authHeaders(accessToken: string): Record<string, string> {
    return { Authorization: accessToken, "Content-Type": "application/json" };
  }
}
