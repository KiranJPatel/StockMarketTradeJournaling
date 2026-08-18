import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { Trade } from "@stock-journal/shared";
import { PrismaService } from "../../common/prisma.service";
import { RedisService } from "../../common/redis.service";
import { computeDailySummaryRows, todayIstDateOnly } from "./business-logic/from-daily-summaries";
import { matchClosedPositions } from "./business-logic/pnl";

/** Redis key holding the ISO timestamp of this cron's last successful
 * pass — see runForAllUsers's doc comment for how it's used. Redis
 * rather than a new DB column/table: this is operational cursor state,
 * not domain data, and every other piece of operational cursor-like
 * state in apps/core (idempotency keys, rate-limit buckets) already
 * lives in Redis for the same reason. */
const LAST_RUN_REDIS_KEY = "daily-summary-cron:last-run-at";

@Injectable()
export class DailySummaryCronService {
  private readonly logger = new Logger(DailySummaryCronService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** 2:00 AM IST — well after market close (15:30 IST) and comfortably
   * before market open the next day, so it never races a still-forming
   * trading day. */
  @Cron("30 20 * * *", { timeZone: "UTC" })
  async runNightly(): Promise<void> {
    await this.runForAllUsers();
  }

  /**
   * Incremental at the USER level, not the day level. Day-level
   * incrementality (only recomputing the specific historical dates that
   * actually changed) would need this cron to persist FIFO open-lot
   * state between runs — matchClosedPositions needs a symbol's ENTIRE
   * trade history to correctly match closes against opens, so you can't
   * safely process "just today's trades" in isolation without already
   * knowing what was still open going into today. That's a real
   * architectural change (a new table tracking remaining open lots per
   * user+symbol), not attempted here.
   *
   * What THIS does: skip users who haven't created, edited, or synced
   * any trade since this cron's last successful pass entirely, rather
   * than re-matching and re-upserting every historical day for EVERY
   * user with any trade at all, every single night, regardless of
   * whether anything about them changed. On a system where most users
   * don't trade every single day, that's the difference between
   * "re-process everyone" and "re-process today's actual handful of
   * active traders" — the common case this was actually costing
   * something in. A user whose OLD trade gets retroactively corrected
   * (e.g. a fee fixed after the fact) is still correctly picked up:
   * Prisma's `@updatedAt` bumps that trade's `updatedAt` regardless of
   * which calendar day the trade itself is dated, and this only ever
   * filters on `updatedAt`, never on `tradedAt`.
   *
   * The high-water mark is set to when THIS pass STARTED, not when it
   * finished — a trade written concurrently with a long-running pass
   * could otherwise fall into the gap between "already scanned past
   * this point" and "before the new mark", and be silently skipped
   * forever. Using the start time means a concurrent write's
   * `updatedAt` (necessarily after the pass started) always compares
   * greater than the new mark, so it's guaranteed to be picked up on
   * the NEXT pass instead.
   *
   * `forceFullScan` bypasses all of this and processes every user with
   * any trade at all, same as this method's original unconditional
   * behavior — an escape hatch for ops (e.g. after a bulk data
   * migration that touched trades without going through Prisma's normal
   * write path, or a flushed Redis instance that already fell back to a
   * full scan on its own but an operator wants to be certain).
   */
  async runForAllUsers(options: { forceFullScan?: boolean } = {}): Promise<void> {
    const since = options.forceFullScan ? null : await this.getLastRunAt();
    const runStartedAt = new Date();

    const userIds = since
      ? await this.prisma.trade.findMany({
          where: { updatedAt: { gt: since } },
          select: { userId: true },
          distinct: ["userId"],
        })
      : await this.prisma.trade.findMany({
          select: { userId: true },
          distinct: ["userId"],
        });

    let anyFailures = false;
    for (const { userId } of userIds) {
      try {
        await this.runForUser(userId);
      } catch (error) {
        // One user's bad data shouldn't block every other user's
        // aggregation for the night — but see below for why a failure
        // here also holds back the high-water mark, rather than just
        // logging and moving on.
        anyFailures = true;
        this.logger.error(
          `Daily summary aggregation failed for user ${userId}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    // Only advance the mark when EVERY user in this pass succeeded. A
    // failed user's trade keeps its existing `updatedAt` — if the mark
    // advanced anyway, that timestamp would fall behind the new `since`
    // on every future run, and that user would never be picked up again
    // by the incremental filter without trading again to bump it
    // themselves. Leaving the mark where it was means the next run
    // reprocesses this whole batch (including whichever users already
    // succeeded, redundant but harmless) rather than silently dropping
    // whoever failed. See runForAllUsers's own doc comment for the
    // rest of this mechanism.
    if (!anyFailures) {
      await this.setLastRunAt(runStartedAt);
    }
  }

  /**
   * Recomputes this ONE user's ENTIRE closed-position history and
   * upserts a row per historical day (today excluded — see
   * todayIstDateOnly). Still full-history per user, even when called
   * incrementally from runForAllUsers above — see that method's doc
   * comment for why day-level incrementality isn't attempted here.
   */
  async runForUser(userId: string): Promise<void> {
    const trades = await this.prisma.trade.findMany({ where: { userId }, orderBy: { tradedAt: "asc" } });
    const asSharedTrades: Trade[] = trades.map((t) => ({
      id: t.id,
      userId: t.userId,
      symbol: t.symbol,
      segment: t.segment,
      side: t.side,
      quantity: Number(t.quantity),
      price: Number(t.price),
      fees: Number(t.fees),
      tradedAt: t.tradedAt.toISOString(),
      source: t.source,
      externalTradeId: t.externalTradeId,
      brokerConnectionId: t.brokerConnectionId,
      notes: t.notes,
      tags: t.tags,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    }));

    const closedPositions = matchClosedPositions(asSharedTrades);
    const rows = computeDailySummaryRows(closedPositions);

    const today = todayIstDateOnly();
    const historicalRows = rows.filter((r) => new Date(r.date) < today);

    for (const row of historicalRows) {
      await this.prisma.dailySummary.upsert({
        where: { userId_date: { userId, date: new Date(row.date) } },
        create: { userId, date: new Date(row.date), ...withoutDate(row) },
        update: withoutDate(row),
      });
    }
  }

  private async getLastRunAt(): Promise<Date | null> {
    const raw = await this.redis.client.get(LAST_RUN_REDIS_KEY);
    return raw ? new Date(raw) : null;
  }

  private async setLastRunAt(date: Date): Promise<void> {
    await this.redis.client.set(LAST_RUN_REDIS_KEY, date.toISOString());
  }
}

function withoutDate<T extends { date: string }>(row: T): Omit<T, "date"> {
  const { date: _date, ...rest } = row;
  return rest;
}
