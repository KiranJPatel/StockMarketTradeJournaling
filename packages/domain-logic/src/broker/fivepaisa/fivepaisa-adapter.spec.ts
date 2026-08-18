import { FivePaisaAdapter, FivePaisaApiError } from "./fivepaisa-adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("FivePaisaAdapter.exchangeAuthCode", () => {
  it("rejects a non-totp_login payload with a clear error", async () => {
    const adapter = new FivePaisaAdapter("app-key", jest.fn());
    await expect(
      adapter.exchangeAuthCode({ kind: "oauth_code", code: "irrelevant" }),
    ).rejects.toThrow(FivePaisaApiError);
  });

  it("returns the access token on a successful login", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ body: { Status: 0, Message: "OK", AccessToken: "tok", ClientCode: "C1" } }));
    const adapter = new FivePaisaAdapter("app-key", fetchFn);
    const result = await adapter.exchangeAuthCode({
      kind: "totp_login",
      clientCode: "C1",
      password: "p",
      totp: "123456",
    });
    expect(result).toEqual({ accessToken: "tok", externalUserId: "C1" });
  });

  it("throws with the API message on a nonzero status", async () => {
    const fetchFn = jest.fn().mockResolvedValue(jsonResponse({ body: { Status: 1, Message: "Invalid TOTP" } }, 400));
    const adapter = new FivePaisaAdapter("app-key", fetchFn);
    await expect(
      adapter.exchangeAuthCode({ kind: "totp_login", clientCode: "C1", password: "p", totp: "000000" }),
    ).rejects.toThrow(/Invalid TOTP/);
  });
});

describe("FivePaisaAdapter.fetchTrades", () => {
  function makeFetchFn(trades: unknown[], scrips: unknown[]) {
    return jest.fn().mockImplementation(async (url: string) => {
      if (url.includes("TradeBook")) return jsonResponse({ body: { Status: 0, Message: "OK", TradeBookDetail: trades } });
      if (url.includes("scripmaster")) return jsonResponse(scrips);
      throw new Error(`Unexpected URL: ${url}`);
    });
  }

  it("resolves trades via the scrip master and maps them", async () => {
    const fetchFn = makeFetchFn(
      [
        {
          Exch: "N",
          ExchType: "C",
          ScripCode: 11536,
          BuySell: "B",
          Qty: 5,
          Rate: 3800.5,
          ExchangeTradeTime: "/Date(1710400200000)/",
          ExchOrderID: "o1",
          TradeId: "t1",
        },
      ],
      [{ ScripCode: 11536, Symbol: "TCS", Exch: "N", ExchType: "C", Series: "EQ", CpType: "XX", LotSize: 1 }],
    );
    const adapter = new FivePaisaAdapter("app-key", fetchFn);

    const trades = await adapter.fetchTrades("token", { from: new Date(0), to: new Date(8640000000000000) });
    expect(trades).toEqual([
      {
        externalTradeId: "t1",
        symbol: "TCS",
        segment: "EQUITY_DELIVERY",
        side: "BUY",
        quantity: 5,
        price: 3800.5,
        tradedAt: "2024-03-14T07:10:00.000Z",
      },
    ]);
  });

  it("silently skips (rather than crashing on) a trade whose ScripCode isn't in the master", async () => {
    const fetchFn = makeFetchFn(
      [
        {
          Exch: "N",
          ExchType: "C",
          ScripCode: 99999, // not in the scrip master below
          BuySell: "B",
          Qty: 5,
          Rate: 100,
          ExchangeTradeTime: "/Date(1710400200000)/",
          ExchOrderID: "o1",
          TradeId: "t1",
        },
      ],
      [],
    );
    const adapter = new FivePaisaAdapter("app-key", fetchFn);
    const trades = await adapter.fetchTrades("token", { from: new Date(0), to: new Date(8640000000000000) });
    expect(trades).toEqual([]);
  });
});
