import path from "node:path";
import { MatchersV3, PactV3 } from "@pact-foundation/pact";
import { FivePaisaAdapter } from "./fivepaisa-adapter";

const { like } = MatchersV3;

const provider = new PactV3({
  consumer: "stock-journal-core",
  provider: "fivepaisa-api",
  dir: path.resolve(__dirname, "../../../pacts"),
  logLevel: "warn",
});

describe("5paisa API contract", () => {
  it("POST .../TradeBook returns a trade list this adapter can parse", async () => {
    await provider
      .given("the authenticated user has at least one trade today")
      .uponReceiving("a request for the trade book")
      .withRequest({
        method: "POST",
        path: "/V1/TradeBook",
        headers: { Authorization: like("Bearer token"), "Content-Type": "application/json" },
      })
      .willRespondWith({
        status: 200,
        headers: { "Content-Type": "application/json" },
        body: {
          body: {
            Status: 0,
            Message: like("OK"),
            TradeBookDetail: [
              {
                Exch: like("N"),
                ExchType: like("C"),
                ScripCode: like(11536),
                BuySell: like("B"),
                Qty: like(5),
                Rate: like(3800.5),
                ExchangeTradeTime: like("/Date(1710400200000)/"),
                ExchOrderID: like("o1"),
                TradeId: like("t1"),
              },
            ],
          },
        },
      })
      .executeTest(async (mockServer) => {
        const adapter = new FivePaisaAdapter(
          "app-key",
          async (url, init) => {
            if (url.toString().includes("scripmaster")) {
              return new Response(
                JSON.stringify([
                  { ScripCode: 11536, Symbol: "TCS", Exch: "N", ExchType: "C", Series: "EQ", CpType: "XX", LotSize: 1 },
                ]),
                { status: 200 },
              );
            }
            return fetch(url, init);
          },
          mockServer.url,
        );

        const trades = await adapter.fetchTrades("token", {
          from: new Date(0),
          to: new Date(8640000000000000),
        });

        expect(trades.length).toBeGreaterThan(0);
        expect(trades[0]).toMatchObject({ symbol: "TCS", side: "BUY", segment: "EQUITY_DELIVERY" });
      });
  });
});
