import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Request, Response } from "express";
import { RedisService } from "../redis.service";
import { RATE_LIMIT_KEY, RateLimitOptions } from "../decorators/rate-limit.decorator";

interface MaybeAuthedRequest extends Request {
  user?: { userId: string };
}

/**
 * Classic token-bucket algorithm, implemented as a single Lua script so
 * the read-compute-write cycle is atomic even under concurrent requests
 * for the same key across multiple Core Service instances (the whole
 * point of doing this in Redis rather than in-process memory — see
 * app.module.ts's ThrottlerModule comment for why THAT one is fine to be
 * per-instance but this one, guarding specifically sensitive endpoints,
 * isn't). State is a Redis hash {tokens, ts}; refill is computed lazily
 * from elapsed wall-clock time on each call rather than via a background
 * timer, so an idle bucket costs nothing between requests.
 */
const TOKEN_BUCKET_SCRIPT = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refill_per_second = tonumber(ARGV[2])
local now_ms = tonumber(ARGV[3])
local requested = tonumber(ARGV[4])

local bucket = redis.call("HMGET", key, "tokens", "ts")
local tokens = tonumber(bucket[1])
local ts = tonumber(bucket[2])

if tokens == nil then
  tokens = capacity
  ts = now_ms
end

local elapsed_seconds = math.max(0, now_ms - ts) / 1000
tokens = math.min(capacity, tokens + elapsed_seconds * refill_per_second)

local allowed = 0
if tokens >= requested then
  tokens = tokens - requested
  allowed = 1
end

redis.call("HMSET", key, "tokens", tostring(tokens), "ts", tostring(now_ms))
-- Bucket is fully refilled well before this TTL elapses for any
-- reasonable capacity/rate combination — just housekeeping so an
-- abandoned key (identity that never calls again) doesn't linger.
redis.call("EXPIRE", key, math.ceil(capacity / refill_per_second) + 60)

return {allowed, tostring(tokens)}
`;

@Injectable()
export class RedisRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.get<RateLimitOptions | undefined>(
      RATE_LIMIT_KEY,
      context.getHandler(),
    );
    if (!options) return true;

    const request = context.switchToHttp().getRequest<MaybeAuthedRequest>();
    const response = context.switchToHttp().getResponse<Response>();

    // Keyed by authenticated user where available (a logged-in user
    // switching IPs shouldn't get a fresh bucket), falling back to IP
    // for pre-auth endpoints like login/signup where there's no user
    // yet — exactly the endpoints this guard exists to protect.
    const identity = request.user?.userId ?? request.ip ?? "unknown";
    const key = `ratelimit:${options.name}:${identity}`;

    const [allowed, remaining] = (await this.redis.client.eval(
      TOKEN_BUCKET_SCRIPT,
      1,
      key,
      options.capacity,
      options.refillPerSecond,
      Date.now(),
      1,
    )) as [number, string];

    response.setHeader("X-RateLimit-Limit", String(options.capacity));
    response.setHeader("X-RateLimit-Remaining", String(Math.floor(Number(remaining))));

    if (allowed !== 1) {
      const retryAfterSeconds = Math.max(1, Math.ceil(1 / options.refillPerSecond));
      response.setHeader("Retry-After", String(retryAfterSeconds));
      throw new HttpException(
        {
          message: `Rate limit exceeded for ${options.name}. Try again in a moment.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
