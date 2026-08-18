import path from "node:path";
import { MatchersV3, PactV3 } from "@pact-foundation/pact";
import { IiflAdapter } from "./iifl-adapter";

const { like, eachLike } = MatchersV3;

const provider = new PactV3({
  consumer: "stock-journal-core",
  provider: "iifl-api",
  dir: path.resolve(__dirname, "../../../pacts"),
  logLevel: "warn",
});

describe("IIFL API contract", () => {
  it("GET /interactive/orders/trades returns a trade list this adapter can parse", async () => {
    await provider
      .given("the authenticated user has at least one trade today")
      .uponReceiving("a request for order trades")
      .withRequest({
        method: "GET",
        path: "/interactive/orders/trades",
        headers: { Authorization: like("token-value") },
      })
      .willRespondWith({
        status: 200,
        headers: { "Content-Type": "application/json" },
        body: {
          type: "success",
          result: eachLike({
            ExchangeSegment: like("NSECM"),
            TradingSymbol: like("TCS"),
            OrderSide: like("BUY"),
            ProductType: like("CNC"),
            TradedQuantity: like(5),
            TradedPrice: like(3800.5),
            ExchangeTransactTime: like("14-Mar-2026 09:20:00"),
            AppOrderID: like("a1"),
            ExchangeOrderID: like("e1"),
          }),
        },
      })
      .executeTest(async (mockServer) => {
        const adapter = new IiflAdapter(
          "app-key",
          async (url, init) => {
            if (url.toString().includes("instruments/master")) {
              return new Response(JSON.stringify([]), { status: 200 });
            }
            return fetch(url, init);
          },
          mockServer.url,
        );

        const trades = await adapter.fetchTrades("token-value", {
          from: new Date(0),
          to: new Date(8640000000000000),
        });

        expect(trades.length).toBeGreaterThan(0);
        expect(trades[0]).toMatchObject({ symbol: "TCS", side: "BUY", segment: "EQUITY_DELIVERY" });
      });
  });
});
