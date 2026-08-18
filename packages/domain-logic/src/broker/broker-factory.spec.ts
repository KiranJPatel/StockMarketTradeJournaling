import { AngelOneAdapter } from "./angelone/angelone-adapter";
import { BrokerCredentials, createBrokerAdapter, isOAuthRedirectBroker, OAUTH_REDIRECT_BROKERS } from "./broker-factory";
import { FivePaisaAdapter } from "./fivepaisa/fivepaisa-adapter";
import { IiflAdapter } from "./iifl/iifl-adapter";
import { UpstoxAdapter } from "./upstox/upstox-adapter";
import { ZerodhaAdapter } from "./zerodha/zerodha-adapter";

describe("createBrokerAdapter", () => {
  it("builds a ZerodhaAdapter from apiKey/apiSecret credentials", () => {
    const adapter = createBrokerAdapter({ broker: "ZERODHA", apiKey: "key", apiSecret: "secret" });
    expect(adapter).toBeInstanceOf(ZerodhaAdapter);
    expect(adapter.brokerName).toBe("ZERODHA");
  });

  it("builds an UpstoxAdapter from clientId/clientSecret/redirectUri credentials", () => {
    const adapter = createBrokerAdapter({
      broker: "UPSTOX",
      clientId: "cid",
      clientSecret: "csecret",
      redirectUri: "https://example.com/callback",
    });
    expect(adapter).toBeInstanceOf(UpstoxAdapter);
    expect(adapter.brokerName).toBe("UPSTOX");
  });

  it("builds an AngelOneAdapter from apiKey-only credentials", () => {
    const adapter = createBrokerAdapter({ broker: "ANGEL_ONE", apiKey: "key" });
    expect(adapter).toBeInstanceOf(AngelOneAdapter);
    expect(adapter.brokerName).toBe("ANGEL_ONE");
  });

  it("builds a FivePaisaAdapter from appKey-only credentials", () => {
    const adapter = createBrokerAdapter({ broker: "FIVEPAISA", appKey: "app-key" });
    expect(adapter).toBeInstanceOf(FivePaisaAdapter);
    expect(adapter.brokerName).toBe("FIVEPAISA");
  });

  it("builds an IiflAdapter from appKey-only credentials", () => {
    const adapter = createBrokerAdapter({ broker: "IIFL", appKey: "app-key" });
    expect(adapter).toBeInstanceOf(IiflAdapter);
    expect(adapter.brokerName).toBe("IIFL");
  });

  it("passes a custom fetchFn through to the constructed adapter rather than defaulting to global fetch", async () => {
    const fetchFn = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: "success", data: { access_token: "tok", user_id: "U1" } }),
      text: async () => "",
    });

    const adapter = createBrokerAdapter({ broker: "ZERODHA", apiKey: "key", apiSecret: "secret" }, fetchFn);
    await adapter.exchangeAuthCode({ kind: "oauth_code", code: "request-token" });

    expect(fetchFn).toHaveBeenCalled();
  });

  it("is exhaustive over every BrokerName — every credentials variant maps to a live adapter, none fall through", () => {
    const allCredentials: BrokerCredentials[] = [
      { broker: "ZERODHA", apiKey: "k", apiSecret: "s" },
      { broker: "UPSTOX", clientId: "c", clientSecret: "s", redirectUri: "https://x" },
      { broker: "ANGEL_ONE", apiKey: "k" },
      { broker: "FIVEPAISA", appKey: "k" },
      { broker: "IIFL", appKey: "k" },
    ];

    const brokerNames = allCredentials.map((c) => createBrokerAdapter(c).brokerName);
    expect(new Set(brokerNames)).toEqual(
      new Set(["ZERODHA", "UPSTOX", "ANGEL_ONE", "FIVEPAISA", "IIFL"]),
    );
  });
});

describe("isOAuthRedirectBroker / OAUTH_REDIRECT_BROKERS", () => {
  it("classifies Zerodha and Upstox as OAuth-redirect brokers", () => {
    expect(isOAuthRedirectBroker("ZERODHA")).toBe(true);
    expect(isOAuthRedirectBroker("UPSTOX")).toBe(true);
  });

  it("classifies Angel One, 5paisa, and IIFL as NOT OAuth-redirect brokers — they authenticate via credentials submitted directly, not a login-URL redirect", () => {
    expect(isOAuthRedirectBroker("ANGEL_ONE")).toBe(false);
    expect(isOAuthRedirectBroker("FIVEPAISA")).toBe(false);
    expect(isOAuthRedirectBroker("IIFL")).toBe(false);
  });

  it("OAUTH_REDIRECT_BROKERS contains exactly Zerodha and Upstox, nothing more or fewer", () => {
    expect(new Set(OAUTH_REDIRECT_BROKERS)).toEqual(new Set(["ZERODHA", "UPSTOX"]));
  });
});
