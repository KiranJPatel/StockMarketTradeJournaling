import { AngelOneAdapter, AngelOneApiError } from "./angelone-adapter";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("AngelOneAdapter.exchangeAuthCode", () => {
  it("rejects a non-totp_login payload with a clear error explaining what's expected", async () => {
    const adapter = new AngelOneAdapter("api-key", jest.fn());
    await expect(
      adapter.exchangeAuthCode({ kind: "oauth_code", code: "irrelevant" }),
    ).rejects.toThrow(AngelOneApiError);
    await expect(
      adapter.exchangeAuthCode({ kind: "oauth_code", code: "irrelevant" }),
    ).rejects.toThrow(/totp_login/);
  });

  it("logs in with clientcode/password/totp and returns the jwt as the access token", async () => {
    const fetchFn = jest.fn().mockResolvedValue(
      jsonResponse({
        status: true,
        message: "SUCCESS",
        data: { jwtToken: "jwt-1", refreshToken: "refresh-1", feedToken: "feed-1" },
      }),
    );
    const adapter = new AngelOneAdapter("api-key", fetchFn);

    const result = await adapter.exchangeAuthCode({
      kind: "totp_login",
      clientCode: "AB1234",
      password: "secret",
      totp: "123456",
    });

    expect(result).toEqual({ accessToken: "jwt-1", refreshToken: "refresh-1", externalUserId: "AB1234" });

    const [, init] = fetchFn.mock.calls[0];
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({ clientcode: "AB1234", password: "secret", totp: "123456" });
  });

  it("throws with the API's message on a failed login", async () => {
    const fetchFn = jest.fn().mockResolvedValue(jsonResponse({ status: false, message: "Invalid totp" }, 400));
    const adapter = new AngelOneAdapter("api-key", fetchFn);
    await expect(
      adapter.exchangeAuthCode({ kind: "totp_login", clientCode: "AB1234", password: "secret", totp: "000000" }),
    ).rejects.toThrow(/Invalid totp/);
  });
});

describe("AngelOneAdapter.fetchTrades", () => {
  it("maps the trade book, combining time-only filltime with today's date", async () => {
    const fetchFn = jest.fn().mockImplementation(async (url: string) => {
      if (url.includes("getTradeBook")) {
        return jsonResponse({
          status: true,
          message: "SUCCESS",
          data: [
            {
              exchange: "NSE",
              tradingsymbol: "TCS",
              symboltoken: "11536",
              transactiontype: "BUY",
              producttype: "DELIVERY",
              fillsize: "5",
              fillprice: "3800.5",
              filltime: "09:20:00",
              tradeid: "t1",
              orderid: "o1",
            },
          ],
        });
      }
      if (url.includes("OpenAPIScripMaster")) return jsonResponse([]);
      throw new Error(`Unexpected URL: ${url}`);
    });
    const adapter = new AngelOneAdapter("api-key", fetchFn);

    const trades = await adapter.fetchTrades("jwt-token", { from: new Date(0), to: new Date(8640000000000000) });
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ symbol: "TCS", side: "BUY", quantity: 5, price: 3800.5 });
  });
});
