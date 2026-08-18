import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaService } from "../prisma.service";
import { EventBusService } from "./event-bus.service";
import { OUTBOX_CLAIM_BATCH_SQL } from "./outbox-sql";

const POLL_INTERVAL_MS = 2000;
const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 5;
/** A row claimed (moved to DISPATCHING) longer than this ago without
 * reaching DISPATCHED/FAILED is assumed to belong to a dispatcher
 * instance that crashed mid-delivery, and is eligible to be claimed
 * again — see claimBatch's query. Comfortably above how long a single
 * `eventBus.dispatch` call should ever realistically take. */
const CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

interface ClaimedRow {
  id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
}

/**
 * Polling dispatcher for the transactional outbox. Safe to run more than
 * one instance of (horizontal scaling of apps/core) — `claimBatch` uses
 * `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING`
 * as a single atomic statement, so two dispatcher instances polling
 * concurrently can never both claim the same row: whichever one's
 * SELECT...FOR UPDATE acquires the row lock first wins it, and the
 * other's SKIP LOCKED means it just moves on to different rows instead
 * of blocking or double-claiming. This replaces the previous plain
 * `findMany` + per-row `update`, which had a real gap between "read as
 * PENDING" and "write as DISPATCHED" that a second instance polling in
 * that window could land in. See OUTBOX_CLAIM_BATCH_SQL's own doc
 * comment (outbox-sql.ts) and outbox-dispatcher.integration.spec.ts for
 * where this concurrency property is actually proven against a real
 * database.
 *
 * Still a fixed-interval poll rather than LISTEN/NOTIFY — that tradeoff
 * (a couple of seconds of dispatch latency in exchange for much simpler
 * code, no separate LISTEN connection to manage) stands regardless of
 * instance count and isn't what this change addresses.
 */
@Injectable()
export class OutboxDispatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxDispatcherService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private isPolling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventBus: EventBusService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.pollOnce(), POLL_INTERVAL_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async pollOnce(): Promise<void> {
    if (this.isPolling) return; // don't overlap polls if one run is slow
    this.isPolling = true;
    try {
      const claimed = await this.claimBatch(BATCH_SIZE);

      for (const event of claimed) {
        await this.deliver(event.id, event.event_type, event.payload as Record<string, unknown>, event.attempts);
      }
    } catch (error) {
      this.logger.error("Outbox poll failed", error instanceof Error ? error.stack : String(error));
    } finally {
      this.isPolling = false;
    }
  }

  /** Atomically moves up to `limit` claimable rows to DISPATCHING and
   * returns them — see this class's doc comment for why this needs to
   * be one statement rather than a separate read-then-write. Claimable
   * means PENDING, or DISPATCHING for longer than CLAIM_TIMEOUT_MS
   * (an orphaned claim from a crashed instance). */
  private async claimBatch(limit: number): Promise<ClaimedRow[]> {
    const staleCutoff = new Date(Date.now() - CLAIM_TIMEOUT_MS);
    return this.prisma.$queryRawUnsafe<ClaimedRow[]>(OUTBOX_CLAIM_BATCH_SQL, limit, staleCutoff);
  }

  private async deliver(
    id: string,
    eventType: string,
    payload: Record<string, unknown>,
    previousAttempts: number,
  ): Promise<void> {
    try {
      await this.eventBus.dispatch(eventType, payload);
      await this.prisma.outboxEvent.update({
        where: { id },
        data: { status: "DISPATCHED", dispatchedAt: new Date() },
      });
    } catch (error) {
      const attempts = previousAttempts + 1;
      const errorMessage = error instanceof Error ? error.message : String(error);
      await this.prisma.outboxEvent.update({
        where: { id },
        data: {
          attempts,
          lastError: errorMessage,
          status: attempts >= MAX_ATTEMPTS ? "FAILED" : "PENDING",
        },
      });
      this.logger.warn(`Outbox event ${id} (${eventType}) failed on attempt ${attempts}: ${errorMessage}`);
    }
  }
}
