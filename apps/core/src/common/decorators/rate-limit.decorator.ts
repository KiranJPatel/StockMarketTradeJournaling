import { SetMetadata } from "@nestjs/common";

export const RATE_LIMIT_KEY = "rate_limit_options";

export interface RateLimitOptions {
  /** Bucket namespace — distinct endpoints sharing a name would share a
   * limit, which is almost never what you want, so this is usually just
   * the endpoint's own name (e.g. "auth.login"). */
  name: string;
  /** Max tokens the bucket can hold — i.e. the largest burst allowed. */
  capacity: number;
  /** Sustained rate the bucket refills at. */
  refillPerSecond: number;
}

/**
 * Per-endpoint rate limiting (architecture doc §22 Security Model:
 * "per-endpoint at Core Service (token bucket in Redis)"), distinct from
 * the app-wide ThrottlerModule registered in app.module.ts — that one is
 * a single per-IP safety net across every route; this is a tighter,
 * per-route (and per-authenticated-user where applicable) limit for
 * specifically sensitive endpoints (auth, broker connect, report
 * generation). Read by RedisRateLimitGuard.
 *
 * Usage: `@RateLimit({ name: "auth.login", capacity: 10, refillPerSecond: 10 / 60 })`
 * (10 attempts, refilling to a fresh 10 over 60s) then
 * `@UseGuards(RedisRateLimitGuard)`.
 */
export const RateLimit = (options: RateLimitOptions) => SetMetadata(RATE_LIMIT_KEY, options);
