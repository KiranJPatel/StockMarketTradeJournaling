/**
 * Runs against a REAL local Redis (see docker-compose.yml), not a mock —
 * unlike RolesGuard's spec, RedisRateLimitGuard has no Prisma dependency
 * at all (only RedisService, which only touches ioredis), so there's no
 * reason to fake anything here. The whole point of this guard is a Lua
 * script's atomicity guarantee; a mocked Redis client would only prove
 * the mock does what we told it to, not that the script is correct.
 *
 * Skipped automatically if REDIS_URL isn't set, rather than failing CI
 * for an unrelated reason — same convention apps/workflows' Postgres
 * integration specs use for DATABASE_URL.
 */
import { Controller, ExecutionContext, Get, INestApplication, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { RateLimit } from "../decorators/rate-limit.decorator";
import { RedisService } from "../redis.service";
import { RedisRateLimitGuard } from "./redis-rate-limit.guard";

const REDIS_AVAILABLE = !!process.env.REDIS_URL;
const describeIfRedis = REDIS_AVAILABLE ? describe : describe.skip;

class FakeAuthGuard {
  static currentUserId: string | undefined = undefined;
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    if (FakeAuthGuard.currentUserId) {
      request.user = { userId: FakeAuthGuard.currentUserId };
    }
    return true;
  }
}

@Controller("test-rate-limited")
class FakeRateLimitedController {
  @Get("tight")
  @UseGuards(FakeAuthGuard, RedisRateLimitGuard)
  @RateLimit({ name: "test.tight", capacity: 3, refillPerSecond: 1 })
  tight() {
    return { ok: true };
  }

  @Get("separate-bucket")
  @UseGuards(FakeAuthGuard, RedisRateLimitGuard)
  @RateLimit({ name: "test.separate-bucket", capacity: 3, refillPerSecond: 1 })
  separateBucket() {
    return { ok: true };
  }

  @Get("unlimited")
  unlimited() {
    return { ok: true };
  }
}

describeIfRedis("RedisRateLimitGuard (real Redis)", () => {
  let app: INestApplication;
  let redisService: RedisService;
  let dateNowSpy: jest.SpyInstance<number, []>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FakeRateLimitedController],
      providers: [
        RedisRateLimitGuard,
        Reflector,
        RedisService,
        { provide: ConfigService, useValue: { get: (_key: string, fallback: string) => fallback } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    redisService = moduleRef.get(RedisService);
    await app.init();
  });

  afterAll(async () => {
    // RedisService implements OnModuleDestroy (calls client.quit() itself)
    // — app.close() already runs that lifecycle hook, so there's nothing
    // further to close here. (An earlier version of this test called
    // redisService.client.quit() again here, which reliably failed with
    // "Connection is closed" — a real double-quit bug in the TEST, not
    // in RedisService.)
    await app.close();
  });

  beforeEach(async () => {
    FakeAuthGuard.currentUserId = undefined;
    // Every test gets a clean slate — buckets are keyed by
    // `ratelimit:<name>:<identity>`, wipe anything this suite created.
    const keys = await redisService.client.keys("ratelimit:test.*");
    if (keys.length > 0) await redisService.client.del(...keys);
  });

  afterEach(() => {
    dateNowSpy?.mockRestore();
  });

  it("allows requests up to capacity, then rejects the next one with 429", async () => {
    FakeAuthGuard.currentUserId = "user-capacity-test";

    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);

    const fourth = await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(429);
    expect(String(fourth.body.message)).toContain("Rate limit exceeded");
  });

  it("sets X-RateLimit-Limit / X-RateLimit-Remaining headers on every response", async () => {
    FakeAuthGuard.currentUserId = "user-headers-test";

    const first = await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    expect(first.headers["x-ratelimit-limit"]).toBe("3");
    expect(first.headers["x-ratelimit-remaining"]).toBe("2");

    const second = await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    expect(second.headers["x-ratelimit-remaining"]).toBe("1");
  });

  it("sets Retry-After on a 429 response", async () => {
    FakeAuthGuard.currentUserId = "user-retry-after-test";
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    }
    const blocked = await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(429);
    expect(blocked.headers["retry-after"]).toBeDefined();
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("refills over time rather than staying exhausted forever", async () => {
    FakeAuthGuard.currentUserId = "user-refill-test";
    const realNow = Date.now();

    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    }
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(429);

    // Simulate 10 real seconds passing (refillPerSecond: 1 → the bucket
    // refills past its capacity of 3, capped at 3 by the script's own
    // min()) without an actual 10-second sleep in the test. A large
    // margin here is deliberate — the bucket's last-updated timestamp
    // was set by the 4th call above at whatever real wall-clock time
    // that request actually completed at (some real but unpredictable
    // number of ms after `realNow`, from actual HTTP+Redis round-trip
    // time), so a tight "jump forward by exactly N seconds" would be
    // flaky; a 10-second jump comfortably swamps that overhead.
    dateNowSpy = jest.spyOn(Date, "now").mockReturnValue(realNow + 10_000);

    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(429);
  });

  it("keeps separate buckets per authenticated user — one user's usage doesn't affect another's", async () => {
    FakeAuthGuard.currentUserId = "user-a";
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer()).get("/test-rate-limited/separate-bucket").expect(200);
    }
    await request(app.getHttpServer()).get("/test-rate-limited/separate-bucket").expect(429);

    FakeAuthGuard.currentUserId = "user-b";
    await request(app.getHttpServer()).get("/test-rate-limited/separate-bucket").expect(200);
  });

  it("keeps separate buckets per @RateLimit name — hitting one endpoint's limit doesn't affect a different endpoint", async () => {
    FakeAuthGuard.currentUserId = "user-cross-endpoint-test";
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    }
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(429);

    // Different @RateLimit name (test.separate-bucket) for the same
    // user — must not be affected by the bucket exhausted above.
    await request(app.getHttpServer()).get("/test-rate-limited/separate-bucket").expect(200);
  });

  it("does not rate-limit a route with no @RateLimit decorator at all", async () => {
    FakeAuthGuard.currentUserId = "user-unlimited-test";
    for (let i = 0; i < 10; i++) {
      await request(app.getHttpServer()).get("/test-rate-limited/unlimited").expect(200);
    }
  });

  it("falls back to IP-based keying when there's no authenticated user (e.g. login/signup)", async () => {
    FakeAuthGuard.currentUserId = undefined; // no request.user populated
    for (let i = 0; i < 3; i++) {
      await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(200);
    }
    // Falls back to request.ip, which is stable across requests from
    // the same supertest agent — the 4th request from the same
    // "anonymous" caller should still be blocked.
    await request(app.getHttpServer()).get("/test-rate-limited/tight").expect(429);
  });
});
