import { IiflAdapter, IiflApiError } from "./iifl-adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("IiflAdapter.exchangeAuthCode", () => {
  it("posts appKey/secretKey and returns the session token", async () => {
    const fetchFn = jest.fn().mockResolvedValue(
      jsonResponse({ type: "success", result: { token: "tok", userID: "U1", isInvestorClient: true } }),
    );
    const adapter = new IiflAdapter("app-key", fetchFn);
    const result = await adapter.exchangeAuthCode({ kind: "secret_key", secretKey: "secret-key-value" });
    expect(result).toEqual({ accessToken: "tok", externalUserId: "U1" });

    const [, init] = fetchFn.mock.calls[0];
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({ appKey: "app-key", secretKey: "secret-key-value", source: "WebAPI" });
  });

  it("rejects a non-secret_key payload with a clear error", async () => {
    const adapter = new IiflAdapter("app-key", jest.fn());
    await expect(
      adapter.exchangeAuthCode({ kind: "oauth_code", code: "irrelevant" }),
    ).rejects.toThrow(IiflApiError);
  });

  it("throws with the API's description on failure", async () => {
    const fetchFn = jest.fn().mockResolvedValue(jsonResponse({ type: "error", description: "Invalid secret key" }, 400));
    const adapter = new IiflAdapter("app-key", fetchFn);
    await expect(
      adapter.exchangeAuthCode({ kind: "secret_key", secretKey: "bad" }),
    ).rejects.toThrow(/Invalid secret key/);
  });
});

describe("IiflAdapter.fetchTrades", () => {
  it("fetches and maps trades", async () => {
    const fetchFn = jest.fn().mockImplementation(async (url: string) => {
      if (url.includes("orders/trades")) {
        return jsonResponse({
          type: "success",
          result: [
            {
              ExchangeSegment: "NSECM",
              TradingSymbol: "TCS",
              OrderSide: "BUY",
              ProductType: "CNC",
              TradedQuantity: 5,
              TradedPrice: 3800,
              ExchangeTransactTime: "14-Mar-2026 09:20:00",
              AppOrderID: "a1",
              ExchangeOrderID: "e1",
            },
          ],
        });
      }
      if (url.includes("instruments/master")) return jsonResponse([]);
      throw new Error(`Unexpected URL: ${url}`);
    });
    const adapter = new IiflAdapter("app-key", fetchFn);

    const trades = await adapter.fetchTrades("token", { from: new Date(0), to: new Date(8640000000000000) });
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ symbol: "TCS", side: "BUY", segment: "EQUITY_DELIVERY" });
  });

  it("throws IiflApiError on failure", async () => {
    const fetchFn = jest.fn().mockResolvedValue(jsonResponse({ type: "error", description: "Token expired" }, 401));
    const adapter = new IiflAdapter("app-key", fetchFn);
    await expect(
      adapter.fetchTrades("token", { from: new Date(0), to: new Date() }),
    ).rejects.toThrow(IiflApiError);
  });
});
