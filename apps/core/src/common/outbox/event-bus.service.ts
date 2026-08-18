import { Injectable, Logger } from "@nestjs/common";

export type EventHandler = (payload: Record<string, unknown>) => Promise<void>;

/**
 * The "in-process event bus" half of architecture doc §22's
 * outbox+event-bus pattern. Deliberately NOT a message queue — modules
 * register handlers in-process (e.g. in their module's constructor), and
 * OutboxDispatcher below calls them directly after reading a PENDING row.
 * This is the right scope for a modular monolith (per the doc's own
 * framing: cross-module boundaries, not cross-service ones); reaching for
 * a real broker (SQS/Kafka/etc.) here would be solving a distribution
 * problem this deployment doesn't have.
 */
@Injectable()
export class EventBusService {
  private readonly logger = new Logger(EventBusService.name);
  private readonly handlers = new Map<string, EventHandler[]>();

  subscribe(eventType: string, handler: EventHandler): void {
    const existing = this.handlers.get(eventType) ?? [];
    this.handlers.set(eventType, [...existing, handler]);
  }

  /** All matching handlers run; one handler's failure doesn't stop the
   * others, but the dispatcher (caller) still needs to know if ANY
   * failed so it can retry the outbox row — so we collect and rethrow. */
  async dispatch(eventType: string, payload: Record<string, unknown>): Promise<void> {
    const handlers = this.handlers.get(eventType) ?? [];
    if (handlers.length === 0) {
      this.logger.debug(`No subscribers for event type "${eventType}"`);
      return;
    }

    const results = await Promise.allSettled(handlers.map((handler) => handler(payload)));
    const failures = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failures.length > 0) {
      throw new Error(
        `${failures.length}/${handlers.length} handler(s) for "${eventType}" failed: ` +
          failures.map((f) => String(f.reason)).join("; "),
      );
    }
  }
}
