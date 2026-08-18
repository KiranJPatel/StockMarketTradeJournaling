import { UpstoxAdapter, UpstoxApiError } from "./upstox-adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("UpstoxAdapter.exchangeAuthCode", () => {
  it("posts the authorization_code grant and returns the access token", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ access_token: "tok", user_id: "U1" }));
    const adapter = new UpstoxAdapter("client-id", "client-secret", "https://app/callback", fetchFn);

    const result = await adapter.exchangeAuthCode({ kind: "oauth_code", code: "auth-code-xyz" });
    expect(result).toEqual({ accessToken: "tok", externalUserId: "U1" });

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.upstox.com/v2/login/authorization/token");
    const body = init.body as URLSearchParams;
    expect(body.get("code")).toBe("auth-code-xyz");
    expect(body.get("grant_type")).toBe("authorization_code");
  });

  it("throws UpstoxApiError with the API's error message on failure", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ errors: [{ error_code: "UDAPI100050", message: "Invalid code" }] }, 400));
    const adapter = new UpstoxAdapter("id", "secret", "https://x", fetchFn);
    await expect(adapter.exchangeAuthCode({ kind: "oauth_code", code: "bad" })).rejects.toThrow(/Invalid code/);
  });
});

describe("UpstoxAdapter.fetchTrades", () => {
  function makeFetchFn(trades: unknown[]) {
    return jest.fn().mockImplementation(async (url: string) => {
      if (url.includes("get-trades-for-day")) return jsonResponse({ status: "success", data: trades });
      if (url.includes("instruments/exchange/NSE.json")) {
        return jsonResponse([
          { trading_symbol: "TCS", exchange: "NSE_EQ", instrument_type: "EQ", lot_size: 1 },
        ]);
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
  }

  it("fetches and maps trades, classifying via the instrument master", async () => {
    const fetchFn = makeFetchFn([
      {
        exchange: "NSE_EQ",
        trading_symbol: "TCS",
        instrument_token: "x",
        transaction_type: "BUY",
        product: "D",
        quantity: 5,
        average_price: 3800,
        trade_date: "2026-03-14",
        order_id: "o1",
        trade_id: "t1",
        exchange_timestamp: "2026-03-14T09:20:00",
      },
    ]);
    const adapter = new UpstoxAdapter("id", "secret", "https://x", fetchFn);

    const trades = await adapter.fetchTrades("token", {
      from: new Date("2026-01-01"),
      to: new Date("2026-12-31"),
    });
    expect(trades).toEqual([
      {
        externalTradeId: "t1",
        symbol: "TCS",
        segment: "EQUITY_DELIVERY",
        side: "BUY",
        quantity: 5,
        price: 3800,
        tradedAt: "2026-03-14T03:50:00.000Z",
      },
    ]);
  });

  it("throws UpstoxApiError when the trades call fails", async () => {
    const fetchFn = jest.fn().mockResolvedValue(jsonResponse({ status: "error", errors: [{ error_code: "E", message: "Session expired" }] }, 401));
    const adapter = new UpstoxAdapter("id", "secret", "https://x", fetchFn);
    await expect(
      adapter.fetchTrades("token", { from: new Date(0), to: new Date() }),
    ).rejects.toThrow(UpstoxApiError);
  });
});
