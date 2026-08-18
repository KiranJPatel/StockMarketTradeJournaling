import { createHash } from "node:crypto";
import { parse as parseCsv } from "csv-parse/sync";
import { BrokerAdapter, BrokerAuthPayload, ExchangedAuthResult, FetchedBrokerTrade, InstrumentInfo } from "../broker-adapter";
import { mapKiteInstrument, mapKiteTrade } from "./kite-mapper";
import { KiteInstrumentRaw, KiteSessionTokenResponse, KiteTradesResponse } from "./kite-types";

const KITE_BASE_URL = "https://api.kite.trade";

export class ZerodhaApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "ZerodhaApiError";
  }
}

/**
 * `fetchFn` is injected (defaults to the global `fetch`) purely so tests
 * can supply a fake without touching the network — this adapter has
 * never been exercised against the live Kite sandbox in this environment
 * (api.kite.trade isn't reachable here). The HTTP call shapes below
 * follow Kite Connect v3's documented contract; verify against a real
 * sandbox account before production use.
 */
export class ZerodhaAdapter implements BrokerAdapter {
  readonly brokerName = "ZERODHA" as const;

  /** Kite has no single-symbol instrument lookup endpoint — only a
   * full-market CSV dump (GET /instruments). Fetched once per adapter
   * instance and cached, rather than re-downloading a many-thousand-row
   * CSV per trade being classified. */
  private instrumentCache: Map<string, InstrumentInfo> | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly apiSecret: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async exchangeAuthCode(payload: BrokerAuthPayload): Promise<ExchangedAuthResult> {
    if (payload.kind !== "oauth_code") {
      throw new ZerodhaApiError(
        `Zerodha expects an oauth_code payload (the request_token from its redirect callback), got "${payload.kind}".`,
        400,
      );
    }
    const authCode = payload.code;
    const checksum = createHash("sha256").update(this.apiKey + authCode + this.apiSecret).digest("hex");

    const response = await this.fetchFn(`${KITE_BASE_URL}/session/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Kite-Version": "3" },
      body: new URLSearchParams({ api_key: this.apiKey, request_token: authCode, checksum }),
    });

    const body = (await response.json()) as KiteSessionTokenResponse;
    if (!response.ok || body.status !== "success" || !body.data) {
      throw new ZerodhaApiError(body.message ?? "Zerodha auth exchange failed", response.status);
    }

    return {
      accessToken: body.data.access_token,
      refreshToken: body.data.refresh_token,
      externalUserId: body.data.user_id,
    };
  }

  async fetchTrades(accessToken: string, window: { from: Date; to: Date }): Promise<FetchedBrokerTrade[]> {
    const response = await this.fetchFn(`${KITE_BASE_URL}/trades`, {
      method: "GET",
      headers: this.authHeaders(accessToken),
    });

    const body = (await response.json()) as KiteTradesResponse;
    if (!response.ok || body.status !== "success" || !body.data) {
      throw new ZerodhaApiError(body.message ?? "Failed to fetch trades from Zerodha", response.status);
    }

    const uniqueSymbols = [...new Set(body.data.map((t) => t.tradingsymbol))];
    const instruments = await Promise.all(
      uniqueSymbols.map((symbol) => this.lookupInstrument(accessToken, symbol)),
    );
    const instrumentBySymbol = new Map(uniqueSymbols.map((symbol, i) => [symbol, instruments[i]]));

    // GET /trades only ever returns the current trading day's fills (see
    // the note on KiteTradeRaw) — the window filter here is a safety net
    // for callers that pass a wider range expecting more, not something
    // that actually extends what Kite returns.
    return body.data
      .map((raw) => mapKiteTrade(raw, instrumentBySymbol.get(raw.tradingsymbol) ?? null))
      .filter((trade) => {
        const tradedAt = new Date(trade.tradedAt).getTime();
        return tradedAt >= window.from.getTime() && tradedAt <= window.to.getTime();
      });
  }

  async lookupInstrument(accessToken: string, tradingSymbol: string): Promise<InstrumentInfo | null> {
    if (!this.instrumentCache) {
      this.instrumentCache = await this.loadInstrumentCache(accessToken);
    }
    return this.instrumentCache.get(tradingSymbol) ?? null;
  }

  private async loadInstrumentCache(accessToken: string): Promise<Map<string, InstrumentInfo>> {
    const response = await this.fetchFn(`${KITE_BASE_URL}/instruments`, {
      method: "GET",
      headers: this.authHeaders(accessToken),
    });
    if (!response.ok) {
      throw new ZerodhaApiError("Failed to fetch Zerodha instrument master", response.status);
    }
    const csvText = await response.text();
    const rows = parseCsv(csvText, { columns: true, skip_empty_lines: true }) as KiteInstrumentRaw[];

    const cache = new Map<string, InstrumentInfo>();
    for (const row of rows) {
      cache.set(row.tradingsymbol, mapKiteInstrument(row));
    }
    return cache;
  }

  private authHeaders(accessToken: string): Record<string, string> {
    return {
      Authorization: `token ${this.apiKey}:${accessToken}`,
      "X-Kite-Version": "3",
    };
  }
}
