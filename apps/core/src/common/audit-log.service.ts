import { Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma-client";
import { PrismaService } from "./prisma.service";

export interface AuditLogEntry {
  userId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}

/**
 * Append-only by construction: this service exposes no update/delete
 * method, and the DB itself rejects UPDATE/DELETE against audit_log via
 * triggers (see the Phase 2 migration) — so even a future bug here can't
 * accidentally make history mutable.
 */
@Injectable()
export class AuditLogService {
  constructor(private readonly prisma: PrismaService) {}

  /** Accepts an optional transaction client so a caller can write the
   * audit row in the SAME transaction as the domain change it's
   * recording — e.g. "broker connection created" should never be
   * recorded if the connection row itself failed to insert. */
  async record(entry: AuditLogEntry, tx: Prisma.TransactionClient | PrismaService = this.prisma): Promise<void> {
    await tx.auditLog.create({
      data: {
        userId: entry.userId,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        metadata: entry.metadata ?? Prisma.JsonNull,
      },
    });
  }
}
