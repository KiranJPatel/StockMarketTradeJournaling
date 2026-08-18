import path from "node:path";
import { MatchersV3, PactV3 } from "@pact-foundation/pact";
import { AngelOneAdapter } from "./angelone-adapter";

const { like, eachLike } = MatchersV3;

const provider = new PactV3({
  consumer: "stock-journal-core",
  provider: "angelone-api",
  dir: path.resolve(__dirname, "../../../pacts"),
  logLevel: "warn",
});

describe("Angel One SmartAPI contract", () => {
  it("GET .../getTradeBook returns a trade list this adapter can parse", async () => {
    await provider
      .given("the authenticated user has at least one trade today")
      .uponReceiving("a request for the trade book")
      .withRequest({
        method: "GET",
        path: "/rest/secure/angelbroking/order/v1/getTradeBook",
        headers: { Authorization: like("Bearer jwt-token") },
      })
      .willRespondWith({
        status: 200,
        headers: { "Content-Type": "application/json" },
        body: {
          status: true,
          message: like("SUCCESS"),
          data: eachLike({
            exchange: like("NSE"),
            tradingsymbol: like("TCS"),
            symboltoken: like("11536"),
            transactiontype: like("BUY"),
            producttype: like("DELIVERY"),
            fillsize: like("5"),
            fillprice: like("3800.50"),
            filltime: like("09:20:00"),
            tradeid: like("t1"),
            orderid: like("o1"),
          }),
        },
      })
      .executeTest(async (mockServer) => {
        const adapter = new AngelOneAdapter(
          "api-key",
          async (url, init) => {
            if (url.toString().includes("OpenAPIScripMaster")) {
              return new Response(JSON.stringify([]), { status: 200 });
            }
            return fetch(url, init);
          },
          mockServer.url,
        );

        const trades = await adapter.fetchTrades("jwt-token", {
          from: new Date(0),
          to: new Date(8640000000000000),
        });

        expect(trades.length).toBeGreaterThan(0);
        expect(trades[0]).toMatchObject({ symbol: "TCS", side: "BUY", segment: "EQUITY_DELIVERY" });
      });
  });
});
