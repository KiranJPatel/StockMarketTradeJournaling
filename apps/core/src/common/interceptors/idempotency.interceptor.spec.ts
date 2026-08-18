/**
 * Runs against a REAL local Redis, not a mock — same reasoning as
 * redis-rate-limit.guard.spec.ts: this interceptor's correctness is
 * about atomic SET...NX lock semantics under concurrent requests, which
 * a mock can't meaningfully verify. Skipped automatically if REDIS_URL
 * isn't set.
 *
 * This interceptor has been relied on since Phase 1 (trade creation,
 * CSV commit, broker sync) with no dedicated test of its own — a real
 * gap this pass closes, made more pressing by this same pass extending
 * its use to five more endpoints (journal entries, strategies/legs, tax
 * report generation/contract notes/rulesets, admin corporate actions).
 */
import { Body, Controller, ExecutionContext, INestApplication, Post, UseGuards, UseInterceptors } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { IDEMPOTENCY_KEY_HEADER } from "@stock-journal/shared";
import { RedisService } from "../redis.service";
import { IdempotencyInterceptor } from "./idempotency.interceptor";

const REDIS_AVAILABLE = !!process.env.REDIS_URL;
const describeIfRedis = REDIS_AVAILABLE ? describe : describe.skip;

class FakeAuthGuard {
  static currentUserId: string | undefined = "user-1";
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    if (FakeAuthGuard.currentUserId) {
      request.user = { userId: FakeAuthGuard.currentUserId };
    }
    return true;
  }
}

let callCount = 0;
let shouldFail = false;

@Controller("test-idempotent")
@UseGuards(FakeAuthGuard)
class FakeIdempotentController {
  @Post("create")
  @UseInterceptors(IdempotencyInterceptor)
  create(@Body() body: { value?: string }) {
    callCount += 1;
    if (shouldFail) {
      throw new Error("simulated downstream failure");
    }
    // Returns something that changes per call (a counter and a random
    // id) specifically so "replayed the cached response" and "actually
    // ran the handler again" are trivially distinguishable in
    // assertions below.
    return { callCount, value: body.value, createdId: `resource-${callCount}` };
  }
}

describeIfRedis("IdempotencyInterceptor (real Redis)", () => {
  let app: INestApplication;
  let redisService: RedisService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FakeIdempotentController],
      providers: [
        RedisService,
        { provide: ConfigService, useValue: { get: (_key: string, fallback: string) => fallback } },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    redisService = moduleRef.get(RedisService);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    callCount = 0;
    shouldFail = false;
    FakeAuthGuard.currentUserId = "user-1";
    const keys = await redisService.client.keys("idem:*");
    if (keys.length > 0) await redisService.client.del(...keys);
  });

  it("proceeds unprotected when no Idempotency-Key header is sent — not every mutating endpoint requires one", async () => {
    await request(app.getHttpServer()).post("/test-idempotent/create").send({ value: "a" }).expect(201);
    await request(app.getHttpServer()).post("/test-idempotent/create").send({ value: "a" }).expect(201);

    expect(callCount).toBe(2); // handler ran both times — no protection without the header
  });

  it("replays the cached response for a repeated key rather than re-running the handler", async () => {
    const first = await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "key-abc")
      .send({ value: "a" })
      .expect(201);

    const second = await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "key-abc")
      .send({ value: "a" })
      .expect(201);

    expect(callCount).toBe(1); // handler only actually ran once
    expect(second.body).toEqual(first.body); // second response is the replayed first one
    expect(second.body.createdId).toBe("resource-1"); // NOT resource-2 — no second resource was created
  });

  it("a DIFFERENT key runs the handler again — this is what lets an admin intentionally regenerate something", async () => {
    await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "key-1")
      .send({ value: "a" })
      .expect(201);

    const second = await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "key-2")
      .send({ value: "a" })
      .expect(201);

    expect(callCount).toBe(2);
    expect(second.body.createdId).toBe("resource-2");
  });

  it("scopes the key per authenticated user — two different users reusing the same key string don't collide", async () => {
    FakeAuthGuard.currentUserId = "user-a";
    await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "shared-key")
      .send({ value: "a" })
      .expect(201);

    FakeAuthGuard.currentUserId = "user-b";
    const second = await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "shared-key")
      .send({ value: "b" })
      .expect(201);

    expect(callCount).toBe(2); // user B's request actually ran, not replayed from user A's cache
    expect(second.body.createdId).toBe("resource-2");
  });

  it("rejects a concurrent request with the same key while the first is still in flight, rather than double-running the handler", async () => {
    // Simulate "still in flight" directly rather than racing two real
    // requests against a fast in-memory handler (which would finish
    // sub-millisecond and not reliably overlap) — this is exactly the
    // state the interceptor itself would leave in Redis mid-request.
    await redisService.client.set(
      `idem:user-1:POST:/test-idempotent/create:key-inflight`,
      "IN_PROGRESS",
      "EX",
      60,
      "NX",
    );

    await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "key-inflight")
      .send({ value: "a" })
      .expect(409);

    expect(callCount).toBe(0); // never ran — rejected before reaching the handler
  });

  it("does NOT cache a failed request — a genuinely failed attempt can be retried with the same key", async () => {
    shouldFail = true;
    await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "key-retry")
      .send({ value: "a" })
      .expect(500);

    expect(callCount).toBe(1);

    shouldFail = false;
    const retry = await request(app.getHttpServer())
      .post("/test-idempotent/create")
      .set(IDEMPOTENCY_KEY_HEADER, "key-retry")
      .send({ value: "a" })
      .expect(201);

    expect(callCount).toBe(2); // the retry actually ran the handler, not blocked by the earlier failure
    expect(retry.body.createdId).toBe("resource-2");
  });
});
