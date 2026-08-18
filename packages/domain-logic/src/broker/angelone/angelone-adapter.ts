import { BrokerAdapter, BrokerAuthPayload, ExchangedAuthResult, FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { mapAngelOneInstrument, mapAngelOneTrade } from "./angelone-mapper";
import { AngelOneInstrumentRaw, AngelOneLoginResponse, AngelOneTradeBookResponse } from "./angelone-types";

const DEFAULT_BASE_URL = "https://apiconnect.angelbroking.com";
const DEFAULT_INSTRUMENTS_URL =
  "https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json";

export class AngelOneApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "AngelOneApiError";
  }
}

/**
 * Angel One's SmartAPI doesn't have an OAuth-redirect flow at all — it
 * logs in with clientcode + password + a live TOTP code. This is
 * exactly what `BrokerAuthPayload`'s `totp_login` variant models (see
 * that type's own doc comment for the history here: this adapter used
 * to accept a JSON-encoded string through the same `authCode: string`
 * parameter every other adapter used, with a runtime parse-and-validate
 * instead of a compile-time-checked shape).
 */
export class AngelOneAdapter implements BrokerAdapter {
  readonly brokerName = "ANGEL_ONE" as const;

  private instrumentCache: Map<string, InstrumentInfo> | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly baseUrl: string = DEFAULT_BASE_URL,
    private readonly instrumentsUrl: string = DEFAULT_INSTRUMENTS_URL,
  ) {}

  async exchangeAuthCode(payload: BrokerAuthPayload): Promise<ExchangedAuthResult> {
    if (payload.kind !== "totp_login") {
      throw new AngelOneApiError(
        `Angel One expects a totp_login payload (clientCode + password + totp), got "${payload.kind}".`,
        400,
      );
    }
    const credentials = payload;

    const response = await this.fetchFn(
      `${this.baseUrl}/rest/auth/angelbroking/user/v1/loginByPassword`,
      {
        method: "POST",
        headers: this.staticHeaders(),
        body: JSON.stringify({
          clientcode: credentials.clientCode,
          password: credentials.password,
          totp: credentials.totp,
        }),
      },
    );

    const body = (await response.json()) as AngelOneLoginResponse;
    if (!response.ok || !body.status || !body.data) {
      throw new AngelOneApiError(body.message || "Angel One login failed", response.status);
    }

    return {
      accessToken: body.data.jwtToken,
      refreshToken: body.data.refreshToken,
      externalUserId: credentials.clientCode,
    };
  }

  async fetchTrades(accessToken: string, window: { from: Date; to: Date }): Promise<FetchedBrokerTrade[]> {
    const response = await this.fetchFn(
      `${this.baseUrl}/rest/secure/angelbroking/order/v1/getTradeBook`,
      { method: "GET", headers: this.authHeaders(accessToken) },
    );

    const body = (await response.json()) as AngelOneTradeBookResponse;
    if (!response.ok || !body.status || !body.data) {
      throw new AngelOneApiError(body.message || "Failed to fetch trades from Angel One", response.status);
    }

    // Trade book has no date field per-trade (see angelone-mapper.ts) —
    // it's inherently a same-day view, so "today" (IST) is the correct
    // date to combine with each trade's time-only filltime.
    const tradeDate = istDateString(new Date());

    const uniqueSymbols = [...new Set(body.data.map((t) => t.tradingsymbol))];
    const instruments = await Promise.all(
      uniqueSymbols.map((symbol) => this.lookupInstrument(accessToken, symbol)),
    );
    const instrumentBySymbol = new Map(uniqueSymbols.map((symbol, i) => [symbol, instruments[i]]));

    return body.data
      .map((raw) => mapAngelOneTrade(raw, tradeDate, instrumentBySymbol.get(raw.tradingsymbol) ?? null))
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

  private async loadInstrumentCache(): Promise<Map<string, InstrumentInfo>> {
    const response = await this.fetchFn(this.instrumentsUrl);
    if (!response.ok) {
      throw new AngelOneApiError("Failed to fetch Angel One instrument master", response.status);
    }
    const rows = (await response.json()) as AngelOneInstrumentRaw[];
    const cache = new Map<string, InstrumentInfo>();
    for (const row of rows) {
      cache.set(row.symbol, mapAngelOneInstrument(row));
    }
    return cache;
  }

  private staticHeaders(): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-PrivateKey": this.apiKey,
      // SmartAPI requires several client-context headers on every call
      // (source IP, MAC address, client device info) that a real
      // integration would populate from the actual request context —
      // omitted here since this adapter has never been run against a
      // live SmartAPI account to confirm what a sandbox actually
      // requires in practice.
      "X-UserType": "USER",
      "X-SourceID": "WEB",
    };
  }

  private authHeaders(accessToken: string): Record<string, string> {
    return { ...this.staticHeaders(), Authorization: `Bearer ${accessToken}` };
  }
}

function istDateString(date: Date): string {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}
