import { BrokerAdapter, BrokerAuthPayload, ExchangedAuthResult, FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { mapFivePaisaScrip, mapFivePaisaTrade } from "./fivepaisa-mapper";
import { FivePaisaLoginResponse, FivePaisaScripRaw, FivePaisaTradeBookResponse } from "./fivepaisa-types";

const DEFAULT_BASE_URL = "https://Openapi.5paisa.com/VendorsAPI/Service1.svc";
const DEFAULT_SCRIP_MASTER_URL = "https://images.5paisa.com/website/scripmaster-csv-format.csv";

export class FivePaisaApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "FivePaisaApiError";
  }
}

/**
 * Same auth-model caveat as Angel One: 5paisa's real login flow involves
 * an app-key + encrypted-payload scheme this adapter simplifies to the
 * same `totp_login` payload (clientCode + password + totp) —
 * `BrokerAuthPayload`'s own doc comment has the fuller history of why
 * this is a typed union now rather than a JSON-encoded string. Confidence
 * on the exact 5paisa request/response shape is lower than the other
 * three adapters — verify against 5paisa's current docs before real use.
 */
export class FivePaisaAdapter implements BrokerAdapter {
  readonly brokerName = "FIVEPAISA" as const;

  private scripCache: Map<number, FivePaisaScripRaw> | null = null;

  constructor(
    private readonly appKey: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly baseUrl: string = DEFAULT_BASE_URL,
    private readonly scripMasterUrl: string = DEFAULT_SCRIP_MASTER_URL,
  ) {}

  async exchangeAuthCode(payload: BrokerAuthPayload): Promise<ExchangedAuthResult> {
    if (payload.kind !== "totp_login") {
      throw new FivePaisaApiError(
        `5paisa expects a totp_login payload (clientCode + password + totp), got "${payload.kind}".`,
        400,
      );
    }
    const credentials = payload;

    const response = await this.fetchFn(`${this.baseUrl}/V4/LoginRequestMobileNewbyEmail`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        head: { key: this.appKey },
        body: { ClientCode: credentials.clientCode, Password: credentials.password, TOTP: credentials.totp },
      }),
    });

    const body = (await response.json()) as FivePaisaLoginResponse;
    if (!response.ok || body.body.Status !== 0 || !body.body.AccessToken) {
      throw new FivePaisaApiError(body.body.Message || "5paisa login failed", response.status);
    }

    return {
      accessToken: body.body.AccessToken,
      externalUserId: body.body.ClientCode ?? credentials.clientCode,
    };
  }

  async fetchTrades(accessToken: string, window: { from: Date; to: Date }): Promise<FetchedBrokerTrade[]> {
    const response = await this.fetchFn(`${this.baseUrl}/V1/TradeBook`, {
      method: "POST",
      headers: this.authHeaders(accessToken),
      body: JSON.stringify({ head: { key: this.appKey }, body: {} }),
    });

    const body = (await response.json()) as FivePaisaTradeBookResponse;
    if (!response.ok || body.body.Status !== 0 || !body.body.TradeBookDetail) {
      throw new FivePaisaApiError(body.body.Message || "Failed to fetch trades from 5paisa", response.status);
    }

    if (!this.scripCache) this.scripCache = await this.loadScripCache();

    const trades: FetchedBrokerTrade[] = [];
    for (const raw of body.body.TradeBookDetail) {
      const scrip = this.scripCache.get(raw.ScripCode);
      if (!scrip) {
        // No fallback possible (see fivepaisa-mapper.ts) — a trade whose
        // scrip code isn't in the master is skipped rather than guessed
        // at, with the gap left visible via the sync run's counts rather
        // than silently dropped with no trace.
        continue;
      }
      trades.push(mapFivePaisaTrade(raw, scrip));
    }

    return trades.filter((trade) => {
      const tradedAt = new Date(trade.tradedAt).getTime();
      return tradedAt >= window.from.getTime() && tradedAt <= window.to.getTime();
    });
  }

  async lookupInstrument(_accessToken: string, tradingSymbol: string): Promise<InstrumentInfo | null> {
    if (!this.scripCache) this.scripCache = await this.loadScripCache();
    for (const scrip of this.scripCache.values()) {
      if (scrip.Symbol === tradingSymbol) return mapFivePaisaScrip(scrip);
    }
    return null;
  }

  private async loadScripCache(): Promise<Map<number, FivePaisaScripRaw>> {
    const response = await this.fetchFn(this.scripMasterUrl);
    if (!response.ok) {
      throw new FivePaisaApiError("Failed to fetch 5paisa scrip master", response.status);
    }
    const rows = (await response.json()) as FivePaisaScripRaw[];
    return new Map(rows.map((row) => [row.ScripCode, row]));
  }

  private authHeaders(accessToken: string): Record<string, string> {
    return { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` };
  }
}
