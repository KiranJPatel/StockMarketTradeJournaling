import { Injectable } from "@nestjs/common";
import { Prisma } from "../../../generated/prisma-client";
import { PrismaService } from "../prisma.service";

/**
 * Transactional outbox (architecture doc §22: "communicating cross-module
 * only through an in-process event bus backed by a transactional outbox
 * table"). `publish` MUST be called with the same `tx` the caller used
 * for its domain write — that's what makes "the trade was inserted" and
 * "an event says a trade was inserted" atomic with each other. Calling
 * this with the default (non-transactional) prisma client defeats the
 * whole point and is only acceptable for genuinely standalone events with
 * no corresponding domain write to be atomic with.
 */
@Injectable()
export class OutboxService {
  constructor(private readonly prisma: PrismaService) {}

  async publish(
    eventType: string,
    payload: Record<string, unknown>,
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<void> {
    await tx.outboxEvent.create({ data: { eventType, payload } });
  }
}
