// See identity.service.spec.ts's top-of-file comment for why this
// module path is mocked rather than imported for real.
jest.mock("../../common/prisma.service", () => ({ PrismaService: class {} }));

import { PrismaService } from "../../common/prisma.service";
import { RedisService } from "../../common/redis.service";
import { DailySummaryCronService } from "./daily-summary-cron.service";

const REDIS_AVAILABLE = !!process.env.REDIS_URL;
const describeIfRedis = REDIS_AVAILABLE ? describe : describe.skip;

/** A closable BUY+SELL pair a few days in the past — safely before
 * `todayIstDateOnly()` regardless of what time this suite runs, so
 * runForUser's `historicalRows` filter always includes the resulting
 * position. Reused across tests via a fresh copy per user (userId
 * baked into the trade ids so different users' fixtures don't collide
 * if a test asserts on ids directly). */
function tradesForUser(userId: string, updatedAt: Date) {
  const entryDate = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
  const exitDate = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
  const base = {
    userId,
    symbol: "RELIANCE",
    segment: "EQUITY_DELIVERY",
    fees: 20,
    source: "MANUAL",
    externalTradeId: null,
    brokerConnectionId: null,
    notes: null,
    tags: [],
    createdAt: entryDate,
    updatedAt,
  };
  return [
    { ...base, id: `${userId}-entry`, side: "BUY", quantity: 10, price: 2500, tradedAt: entryDate },
    { ...base, id: `${userId}-exit`, side: "SELL", quantity: 10, price: 2600, tradedAt: exitDate },
  ];
}

describeIfRedis("DailySummaryCronService (real Redis for the cursor)", () => {
  let prisma: any;
  let redis: RedisService;
  let service: DailySummaryCronService;
  let upsertedUserIds: string[];

  beforeAll(() => {
    redis = new RedisService({ get: (_k: string, fallback: string) => fallback } as any);
  });

  afterAll(async () => {
    await redis.client.quit();
  });

  beforeEach(async () => {
    await redis.client.del("daily-summary-cron:last-run-at");

    upsertedUserIds = [];
    prisma = new PrismaService();
    prisma.trade = { findMany: jest.fn() };
    prisma.dailySummary = {
      upsert: jest.fn().mockImplementation(async ({ where }: any) => {
        upsertedUserIds.push(where.userId_date.userId);
      }),
    };

    service = new DailySummaryCronService(prisma, redis);
  });

  function mockTradeData(usersWithTrades: Record<string, ReturnType<typeof tradesForUser>>) {
    prisma.trade.findMany.mockImplementation(async (args: any) => {
      if (args.select?.userId && args.distinct) {
        // The "which users have relevant trades" query.
        const cutoff: Date | undefined = args.where?.updatedAt?.gt;
        const userIds = Object.entries(usersWithTrades)
          .filter(([, trades]) => !cutoff || trades.some((t) => t.updatedAt > cutoff))
          .map(([userId]) => userId);
        return userIds.map((userId) => ({ userId }));
      }
      // runForUser's own "give me this user's full trade history" query.
      return usersWithTrades[args.where.userId] ?? [];
    });
  }

  it("on the very first run (no cursor yet), processes every user with any trade at all", async () => {
    mockTradeData({
      "user-1": tradesForUser("user-1", new Date("2020-01-01")), // old trade, still included on a first run
      "user-2": tradesForUser("user-2", new Date("2020-01-01")),
    });

    await service.runForAllUsers();

    expect(new Set(upsertedUserIds)).toEqual(new Set(["user-1", "user-2"]));
  });

  it("sets a cursor after a fully-successful run", async () => {
    mockTradeData({ "user-1": tradesForUser("user-1", new Date()) });
    await service.runForAllUsers();

    const stored = await redis.client.get("daily-summary-cron:last-run-at");
    expect(stored).not.toBeNull();
    expect(new Date(stored!).getTime()).not.toBeNaN();
  });

  it("on a later run, skips users with no trade changes since the cursor", async () => {
    // First run establishes the cursor.
    mockTradeData({ "user-1": tradesForUser("user-1", new Date()) });
    await service.runForAllUsers();
    const cursorAfterFirstRun = new Date(
      (await redis.client.get("daily-summary-cron:last-run-at"))!,
    );
    upsertedUserIds = [];

    // Second run: user-1 has no NEW changes (same old updatedAt),
    // user-2 has a trade updated safely after the cursor (a full second
    // later, not just `new Date()` called moments after the first run —
    // close enough together that the two could otherwise land in the
    // same millisecond and make this assertion timing-dependent rather
    // than a real test of the >-comparison).
    mockTradeData({
      "user-1": tradesForUser("user-1", new Date(cursorAfterFirstRun.getTime() - 60 * 60 * 1000)), // before cursor
      "user-2": tradesForUser("user-2", new Date(cursorAfterFirstRun.getTime() + 1000)), // after cursor
    });
    await service.runForAllUsers();

    expect(upsertedUserIds).not.toContain("user-1");
    expect(new Set(upsertedUserIds)).toEqual(new Set(["user-2"]));
  });

  it("does NOT advance the cursor when a user's processing fails — so they get retried, not silently dropped", async () => {
    mockTradeData({
      "user-1": tradesForUser("user-1", new Date()),
      "user-2": tradesForUser("user-2", new Date()),
    });
    // user-2's fixture will make runForUser blow up.
    prisma.dailySummary.upsert.mockImplementation(async ({ where }: any) => {
      if (where.userId_date.userId === "user-2") throw new Error("simulated DB failure");
      upsertedUserIds.push(where.userId_date.userId);
    });

    await service.runForAllUsers();

    const stored = await redis.client.get("daily-summary-cron:last-run-at");
    expect(stored).toBeNull(); // cursor withheld because user-2 failed
  });

  it("a withheld cursor means the NEXT run reprocesses the whole batch, including whoever already succeeded", async () => {
    mockTradeData({
      "user-1": tradesForUser("user-1", new Date()),
      "user-2": tradesForUser("user-2", new Date()),
    });
    let user2ShouldFail = true;
    prisma.dailySummary.upsert.mockImplementation(async ({ where }: any) => {
      if (where.userId_date.userId === "user-2" && user2ShouldFail) {
        throw new Error("simulated DB failure");
      }
      upsertedUserIds.push(where.userId_date.userId);
    });

    await service.runForAllUsers(); // user-1 succeeds, user-2 fails, cursor withheld
    expect(upsertedUserIds).toEqual(["user-1"]);

    upsertedUserIds = [];
    user2ShouldFail = false;
    await service.runForAllUsers(); // cursor still unset -> full rescan

    expect(new Set(upsertedUserIds)).toEqual(new Set(["user-1", "user-2"]));
  });

  it("forceFullScan bypasses the cursor even when one exists", async () => {
    mockTradeData({ "user-1": tradesForUser("user-1", new Date()) });
    await service.runForAllUsers(); // establishes a cursor
    upsertedUserIds = [];

    mockTradeData({
      "user-1": tradesForUser("user-1", new Date(Date.now() - 60 * 60 * 1000)), // before cursor
    });
    await service.runForAllUsers({ forceFullScan: true });

    expect(upsertedUserIds).toContain("user-1");
  });

  it("runForUser only upserts HISTORICAL rows, never today's still-forming day", async () => {
    // Pinned to a fixed moment safely mid-day in both UTC and IST terms
    // (09:00 UTC = 14:30 IST, 15 June 2026) rather than the real
    // wall-clock time the test happens to run at. This matters because
    // computeDailySummaryRows groups a position's date by slicing its
    // UTC ISO string (`exitDate.slice(0, 10)`), while todayIstDateOnly
    // computes "today" with an IST (+5:30) offset applied — the two can
    // disagree by a calendar day for any timestamp in the 18:30–23:59
    // UTC window (00:00–05:29 IST). That window can never contain a
    // REAL trade (NSE trading hours are 03:45–10:00 UTC, which sits
    // safely inside a single day either way — see the main README's
    // Known Gaps for this narrow, real-but-production-harmless
    // inconsistency), so pinning "now" to a realistic market-hours
    // moment makes this test deterministic without depending on when
    // it happens to actually run.
    const pinnedNow = new Date("2026-06-15T09:00:00.000Z");
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] }).setSystemTime(pinnedNow);

    prisma.trade.findMany.mockResolvedValue([
      {
        id: "e1",
        userId: "user-1",
        symbol: "TCS",
        segment: "EQUITY_INTRADAY",
        side: "BUY",
        quantity: 5,
        price: 3000,
        fees: 10,
        tradedAt: pinnedNow,
        source: "MANUAL",
        externalTradeId: null,
        brokerConnectionId: null,
        notes: null,
        tags: [],
        createdAt: pinnedNow,
        updatedAt: pinnedNow,
      },
      {
        id: "e2",
        userId: "user-1",
        symbol: "TCS",
        segment: "EQUITY_INTRADAY",
        side: "SELL",
        quantity: 5,
        price: 3050,
        fees: 10,
        tradedAt: new Date(pinnedNow.getTime() + 60_000),
        source: "MANUAL",
        externalTradeId: null,
        brokerConnectionId: null,
        notes: null,
        tags: [],
        createdAt: pinnedNow,
        updatedAt: pinnedNow,
      },
    ]);

    await service.runForUser("user-1");

    expect(prisma.dailySummary.upsert).not.toHaveBeenCalled();

    jest.useRealTimers();
  });
});
