import { BrokerName } from "@stock-journal/shared";
import { BrokerAdapter } from "./broker-adapter";
import { ZerodhaAdapter } from "./zerodha/zerodha-adapter";
import { UpstoxAdapter } from "./upstox/upstox-adapter";
import { AngelOneAdapter } from "./angelone/angelone-adapter";
import { FivePaisaAdapter } from "./fivepaisa/fivepaisa-adapter";
import { IiflAdapter } from "./iifl/iifl-adapter";

/**
 * Per-broker credential shape. A discriminated union (tagged on `broker`)
 * rather than one big optional-everything bag — the whole point is that
 * TypeScript can narrow which fields are actually required for a given
 * broker, and callers can't accidentally build a ZERODHA credential
 * object out of UPSTOX env vars.
 *
 * Deliberately covers only what each adapter's constructor needs to
 * authenticate — the two OAuth-redirect brokers (apiKey/secret or
 * client id/secret + redirect URI) and the three that authenticate via
 * app key alone (Angel One, 5paisa, IIFL — see each adapter's class doc
 * for why `exchangeAuthCode` is overloaded differently for these three).
 */
export type BrokerCredentials =
  | { broker: "ZERODHA"; apiKey: string; apiSecret: string }
  | { broker: "UPSTOX"; clientId: string; clientSecret: string; redirectUri: string }
  | { broker: "ANGEL_ONE"; apiKey: string }
  | { broker: "FIVEPAISA"; appKey: string }
  | { broker: "IIFL"; appKey: string };

/**
 * Single place that knows how to turn a broker name + its credentials
 * into a live BrokerAdapter instance. Both apps/core (the synchronous
 * auth-code exchange during the connect flow) and apps/workflows (fetch
 * activities, which need an adapter per BrokerConnection row) go through
 * this rather than each `new`-ing up the right adapter class themselves
 * — see each caller's broker-registry/config module for where the
 * env-var → BrokerCredentials mapping happens; this function is
 * deliberately Nest/env-agnostic so it stays usable from either app and
 * from tests without a DI container.
 */
export function createBrokerAdapter(
  credentials: BrokerCredentials,
  fetchFn: typeof fetch = fetch,
): BrokerAdapter {
  switch (credentials.broker) {
    case "ZERODHA":
      return new ZerodhaAdapter(credentials.apiKey, credentials.apiSecret, fetchFn);
    case "UPSTOX":
      return new UpstoxAdapter(
        credentials.clientId,
        credentials.clientSecret,
        credentials.redirectUri,
        fetchFn,
      );
    case "ANGEL_ONE":
      return new AngelOneAdapter(credentials.apiKey, fetchFn);
    case "FIVEPAISA":
      return new FivePaisaAdapter(credentials.appKey, fetchFn);
    case "IIFL":
      return new IiflAdapter(credentials.appKey, fetchFn);
    default: {
      // Exhaustiveness check: if BrokerName ever gains a member without
      // a matching BrokerCredentials variant, this is a compile error
      // here rather than a silent runtime fallthrough.
      const _exhaustive: never = credentials;
      throw new Error(`Unsupported broker: ${(_exhaustive as { broker: BrokerName }).broker}`);
    }
  }
}

/** The brokers that authenticate via an OAuth redirect + request-token
 * exchange (a "login URL" the user is sent to, then redirected back
 * with a code). Angel One / 5paisa / IIFL don't have this shape — see
 * their adapters' `exchangeAuthCode` overloads. Callers building a
 * broker-connect UI/API use this to decide whether a login-URL step
 * applies at all. */
export const OAUTH_REDIRECT_BROKERS: readonly BrokerName[] = ["ZERODHA", "UPSTOX"];

export function isOAuthRedirectBroker(broker: BrokerName): boolean {
  return OAUTH_REDIRECT_BROKERS.includes(broker);
}
