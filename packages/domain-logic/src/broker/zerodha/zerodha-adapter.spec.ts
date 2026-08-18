import { createHash } from "node:crypto";
import { ZerodhaAdapter, ZerodhaApiError } from "./zerodha-adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as Response;
}

function textResponse(text: string, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text),
    text: async () => text,
  } as Response;
}

describe("ZerodhaAdapter.exchangeAuthCode", () => {
  it("computes the checksum as sha256(apiKey + requestToken + apiSecret) and posts it", async () => {
    const fetchFn = jest.fn().mockResolvedValue(
      jsonResponse({ status: "success", data: { access_token: "tok", user_id: "AB1234" } }),
    );
    const adapter = new ZerodhaAdapter("my-api-key", "my-api-secret", fetchFn);

    const result = await adapter.exchangeAuthCode({ kind: "oauth_code", code: "request-token-xyz" });

    expect(result).toEqual({ accessToken: "tok", refreshToken: undefined, externalUserId: "AB1234" });

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.kite.trade/session/token");
    const body = init.body as URLSearchParams;
    const expectedChecksum = createHash("sha256")
      .update("my-api-key" + "request-token-xyz" + "my-api-secret")
      .digest("hex");
    expect(body.get("checksum")).toBe(expectedChecksum);
    expect(body.get("api_key")).toBe("my-api-key");
    expect(body.get("request_token")).toBe("request-token-xyz");
  });

  it("throws ZerodhaApiError when Kite reports an error status", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ status: "error", message: "Invalid checksum" }, 403));
    const adapter = new ZerodhaAdapter("key", "secret", fetchFn);
    const authPayload = { kind: "oauth_code" as const, code: "bad-token" };

    await expect(adapter.exchangeAuthCode(authPayload)).rejects.toThrow(ZerodhaApiError);
    await expect(adapter.exchangeAuthCode(authPayload)).rejects.toThrow(/Invalid checksum/);
  });
});

describe("ZerodhaAdapter.fetchTrades", () => {
  const instrumentsCsv =
    "instrument_token,tradingsymbol,exchange,instrument_type,lot_size\n" +
    "1,INFY,NSE,EQ,1\n" +
    "2,NIFTY26MARFUT,NFO,FUT,50\n";

  function makeFetchFn(trades: unknown[]) {
    return jest.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/trades")) return jsonResponse({ status: "success", data: trades });
      if (url.endsWith("/instruments")) return textResponse(instrumentsCsv);
      throw new Error(`Unexpected URL in test: ${url}`);
    });
  }

  it("fetches trades and classifies segment via the instrument master", async () => {
    const fetchFn = makeFetchFn([
      {
        trade_id: "T1",
        order_id: "O1",
        exchange: "NSE",
        tradingsymbol: "INFY",
        product: "CNC",
        transaction_type: "BUY",
        quantity: 10,
        average_price: 1500,
        fill_timestamp: "2026-03-14 09:15:00",
      },
      {
        trade_id: "T2",
        order_id: "O2",
        exchange: "NFO",
        tradingsymbol: "NIFTY26MARFUT",
        product: "NRML",
        transaction_type: "SELL",
        quantity: 50,
        average_price: 22000,
        fill_timestamp: "2026-03-14 10:00:00",
      },
    ]);
    const adapter = new ZerodhaAdapter("key", "secret", fetchFn);

    const trades = await adapter.fetchTrades("access-token", {
      from: new Date("2026-01-01T00:00:00Z"),
      to: new Date("2026-12-31T00:00:00Z"),
    });

    expect(trades).toHaveLength(2);
    expect(trades[0]).toMatchObject({ externalTradeId: "T1", symbol: "INFY", segment: "EQUITY_DELIVERY" });
    expect(trades[1]).toMatchObject({
      externalTradeId: "T2",
      symbol: "NIFTY26MARFUT",
      segment: "FNO_FUTURES",
    });
  });

  it("filters out trades outside the requested window", async () => {
    const fetchFn = makeFetchFn([
      {
        trade_id: "T1",
        order_id: "O1",
        exchange: "NSE",
        tradingsymbol: "INFY",
        product: "CNC",
        transaction_type: "BUY",
        quantity: 10,
        average_price: 1500,
        fill_timestamp: "2026-03-14 09:15:00",
      },
    ]);
    const adapter = new ZerodhaAdapter("key", "secret", fetchFn);

    const trades = await adapter.fetchTrades("access-token", {
      from: new Date("2026-01-01T00:00:00Z"),
      to: new Date("2026-02-01T00:00:00Z"), // before the trade's date
    });

    expect(trades).toHaveLength(0);
  });

  it("caches the instrument master across multiple lookups instead of re-fetching", async () => {
    const fetchFn = makeFetchFn([
      {
        trade_id: "T1",
        order_id: "O1",
        exchange: "NSE",
        tradingsymbol: "INFY",
        product: "CNC",
        transaction_type: "BUY",
        quantity: 10,
        average_price: 1500,
        fill_timestamp: "2026-03-14 09:15:00",
      },
      {
        trade_id: "T2",
        order_id: "O2",
        exchange: "NSE",
        tradingsymbol: "INFY",
        product: "CNC",
        transaction_type: "SELL",
        quantity: 10,
        average_price: 1600,
        fill_timestamp: "2026-03-15 09:15:00",
      },
    ]);
    const adapter = new ZerodhaAdapter("key", "secret", fetchFn);

    await adapter.fetchTrades("access-token", { from: new Date(0), to: new Date(8640000000000000) });

    const instrumentCalls = fetchFn.mock.calls.filter(([url]: [string]) => url.endsWith("/instruments"));
    expect(instrumentCalls).toHaveLength(1); // not once per trade
  });

  it("throws ZerodhaApiError when the trades call fails", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ status: "error", message: "Session expired" }, 403));
    const adapter = new ZerodhaAdapter("key", "secret", fetchFn);

    await expect(
      adapter.fetchTrades("access-token", { from: new Date(0), to: new Date() }),
    ).rejects.toThrow(/Session expired/);
  });
});
