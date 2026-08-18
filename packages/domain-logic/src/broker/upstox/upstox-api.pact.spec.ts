import path from "node:path";
import { MatchersV3, PactV3 } from "@pact-foundation/pact";
import { UpstoxAdapter } from "./upstox-adapter";

const { like, eachLike } = MatchersV3;

/**
 * Consumer-driven contract test (architecture doc §Phase-3: "each
 * [broker adapter] shipped with its own Pact contract suite before
 * merging"). This defines, from OUR side as the consumer, exactly what
 * shape of request we send and what response shape we need back — spun
 * up against a real local mock HTTP server (no network access needed,
 * and none of Upstox's real infrastructure involved). If Upstox's team
 * ran the corresponding provider verification against this same pact
 * file, it would confirm their real API still satisfies it — that
 * publish/verify loop isn't set up here (would need a live Pact Broker
 * and coordination with Upstox, both out of reach in this environment),
 * but the consumer side is fully real and does run.
 */
const provider = new PactV3({
  consumer: "stock-journal-core",
  provider: "upstox-api",
  dir: path.resolve(__dirname, "../../../pacts"),
  logLevel: "warn",
});

describe("Upstox API contract", () => {
  it("GET /order/trades/get-trades-for-day returns a trade list this adapter can parse", async () => {
    await provider
      .given("the authenticated user has at least one trade today")
      .uponReceiving("a request for today's trades")
      .withRequest({
        method: "GET",
        path: "/v2/order/trades/get-trades-for-day",
        headers: { Authorization: like("Bearer some-token") },
      })
      .willRespondWith({
        status: 200,
        headers: { "Content-Type": "application/json" },
        body: {
          status: "success",
          data: eachLike({
            exchange: like("NSE_EQ"),
            trading_symbol: like("TCS"),
            instrument_token: like("NSE_EQ|INE467B01029"),
            transaction_type: like("BUY"),
            product: like("D"),
            quantity: like(5),
            average_price: like(3800.5),
            trade_date: like("2026-03-14"),
            order_id: like("o1"),
            trade_id: like("t1"),
          }),
        },
      })
      .executeTest(async (mockServer) => {
        // Point the adapter's trades-fetch endpoint at the Pact mock
        // server. Instrument lookup is stubbed directly (returns an
        // empty list, falling back to symbol-pattern classification)
        // rather than pulled into this pact — Pact mocks one provider
        // relationship per pact file, and Upstox's instrument-master
        // file is a separate, unauthenticated static asset, not part of
        // the trades API contract.
        const adapter = new UpstoxAdapter(
          "client-id",
          "client-secret",
          "https://app/callback",
          async (url, init) => {
            if (url.toString().includes("instruments")) {
              return new Response(JSON.stringify([]), { status: 200 });
            }
            return fetch(url, init);
          },
          mockServer.url + "/v2",
        );

        const trades = await adapter.fetchTrades("some-token", {
          from: new Date(0),
          to: new Date(8640000000000000),
        });

        expect(trades.length).toBeGreaterThan(0);
        expect(trades[0]).toMatchObject({ symbol: "TCS", side: "BUY", segment: "EQUITY_DELIVERY" });
      });
  });
});
