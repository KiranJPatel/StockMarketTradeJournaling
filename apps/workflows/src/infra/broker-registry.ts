import { BrokerName } from "@stock-journal/shared";
import { BrokerAdapter, BrokerCredentials, CircuitBreaker, createBrokerAdapter } from "@stock-journal/domain-logic";

/**
 * Per-broker adapter + circuit breaker cache, keyed by BrokerName. Each
 * BrokerConnection row carries which broker it belongs to (see
 * broker-repository.ts's BrokerConnectionRow), so a sync activity looks
 * up the adapter for THAT connection's broker rather than assuming
 * Zerodha — this is what actually wires Upstox/Angel One/5paisa/IIFL
 * into the sync path; the adapters themselves (packages/domain-logic)
 * and the credentials factory (createBrokerAdapter) already existed,
 * nothing here previously called them for a connection that wasn't
 * Zerodha.
 *
 * One breaker per broker (not one shared breaker for all brokers) —
 * Zerodha having an outage shouldn't trip the breaker for Upstox calls,
 * they're independent upstream dependencies.
 */
const adapters = new Map<BrokerName, BrokerAdapter>();
const breakers = new Map<BrokerName, CircuitBreaker>();

export function getBrokerAdapter(broker: BrokerName): BrokerAdapter {
  const cached = adapters.get(broker);
  if (cached) return cached;

  const adapter = createBrokerAdapter(buildCredentials(broker));
  adapters.set(broker, adapter);
  return adapter;
}

export function getBrokerCircuitBreaker(broker: BrokerName): CircuitBreaker {
  const cached = breakers.get(broker);
  if (cached) return cached;

  const breaker = new CircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 60_000 });
  breakers.set(broker, breaker);
  return breaker;
}

function buildCredentials(broker: BrokerName): BrokerCredentials {
  switch (broker) {
    case "ZERODHA":
      return { broker, apiKey: requireEnv("ZERODHA_API_KEY"), apiSecret: requireEnv("ZERODHA_API_SECRET") };
    case "UPSTOX":
      return {
        broker,
        clientId: requireEnv("UPSTOX_CLIENT_ID"),
        clientSecret: requireEnv("UPSTOX_CLIENT_SECRET"),
        redirectUri: requireEnv("UPSTOX_REDIRECT_URI"),
      };
    case "ANGEL_ONE":
      return { broker, apiKey: requireEnv("ANGEL_ONE_API_KEY") };
    case "FIVEPAISA":
      return { broker, appKey: requireEnv("FIVEPAISA_APP_KEY") };
    case "IIFL":
      return { broker, appKey: requireEnv("IIFL_APP_KEY") };
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}
