import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { BrokerConnectionSummary, BrokerName, CorporateAction as CorporateActionDto } from "@stock-journal/shared";
import { CorporateActionAdjustment as CorporateActionAdjustmentDto } from "@stock-journal/shared";
import {
  BrokerAuthPayload,
  BrokerCredentials,
  EncryptionService,
  buildReconciliationWorkflowId,
  buildSyncWorkflowId,
  createBrokerAdapter,
  isOAuthRedirectBroker,
  istDayKey,
  USER_DECISION_SIGNAL_NAME,
} from "@stock-journal/domain-logic";
import { AuditLogService } from "../../common/audit-log.service";
import { TemporalClientService } from "./temporal-client.service";
import { CompleteBrokerConnectionDto, CreateCorporateActionDto } from "./dto/broker.dto";
import { OutboxService } from "../../common/outbox/outbox.service";
import { PrismaService } from "../../common/prisma.service";

@Injectable()
export class BrokerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly auditLog: AuditLogService,
    private readonly outbox: OutboxService,
    private readonly temporal: TemporalClientService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Only the two OAuth-redirect brokers (Zerodha, Upstox) have a "send
   * the user to this URL, they come back with a code" flow — Angel One /
   * 5paisa / IIFL authenticate via credentials submitted directly to
   * POST /broker/:broker/connect instead (see CompleteBrokerConnectionDto's
   * doc comment), so there's no login URL to hand back for them.
   */
  getLoginUrl(broker: BrokerName): string {
    if (!isOAuthRedirectBroker(broker)) {
      throw new BadRequestException(
        `${broker} does not use a redirect login flow — call POST /broker/${broker.toLowerCase()}/connect directly with its credentials instead.`,
      );
    }

    if (broker === "ZERODHA") {
      const apiKey = this.config.getOrThrow<string>("ZERODHA_API_KEY");
      return `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(apiKey)}`;
    }

    // UPSTOX
    const clientId = this.config.getOrThrow<string>("UPSTOX_CLIENT_ID");
    const redirectUri = this.config.getOrThrow<string>("UPSTOX_REDIRECT_URI");
    return (
      `https://api.upstox.com/v2/login/authorization/dialog?response_type=code` +
      `&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}`
    );
  }

  async completeConnection(
    userId: string,
    broker: BrokerName,
    dto: CompleteBrokerConnectionDto,
  ): Promise<BrokerConnectionSummary> {
    const authPayload = this.buildAuthPayload(broker, dto);
    const adapter = createBrokerAdapter(this.buildCredentials(broker));
    const exchanged = await adapter.exchangeAuthCode(authPayload);
    const keyId = this.config.get<string>("KMS_KEY_ID", "local-dev-key");

    const encryptedAccess = await this.encryption.encryptField(exchanged.accessToken, keyId);
    const encryptedRefresh = exchanged.refreshToken
      ? await this.encryption.encryptField(exchanged.refreshToken, keyId)
      : null;

    const connection = await this.prisma.$transaction(async (tx) => {
      const record = await tx.brokerConnection.upsert({
        where: { userId_broker: { userId, broker } },
        create: {
          userId,
          broker,
          status: "ACTIVE",
          externalUserId: exchanged.externalUserId,
          encryptedAccessToken: encryptedAccess.ciphertext,
          accessTokenIv: encryptedAccess.iv,
          accessTokenAuthTag: encryptedAccess.authTag,
          encryptedRefreshToken: encryptedRefresh?.ciphertext,
          refreshTokenIv: encryptedRefresh?.iv,
          refreshTokenAuthTag: encryptedRefresh?.authTag,
          wrappedDataKey: encryptedAccess.wrappedDataKey,
          kmsKeyId: keyId,
        },
        update: {
          status: "ACTIVE",
          externalUserId: exchanged.externalUserId,
          encryptedAccessToken: encryptedAccess.ciphertext,
          accessTokenIv: encryptedAccess.iv,
          accessTokenAuthTag: encryptedAccess.authTag,
          encryptedRefreshToken: encryptedRefresh?.ciphertext,
          refreshTokenIv: encryptedRefresh?.iv,
          refreshTokenAuthTag: encryptedRefresh?.authTag,
          wrappedDataKey: encryptedAccess.wrappedDataKey,
          kmsKeyId: keyId,
        },
      });

      await this.auditLog.record(
        { userId, action: "broker_connection.connected", entityType: "BrokerConnection", entityId: record.id },
        tx,
      );
      await this.outbox.publish(
        "broker_connection.connected",
        { userId, brokerConnectionId: record.id, broker },
        tx,
      );

      return record;
    });

    return this.toSummary(connection);
  }

  async listConnections(userId: string): Promise<BrokerConnectionSummary[]> {
    const connections = await this.prisma.brokerConnection.findMany({ where: { userId } });
    return connections.map((c) => this.toSummary(c));
  }

  async disconnect(userId: string, connectionId: string): Promise<void> {
    const connection = await this.getOwnedConnection(userId, connectionId);
    await this.prisma.$transaction(async (tx) => {
      await tx.brokerConnection.update({ where: { id: connection.id }, data: { status: "REVOKED" } });
      await this.auditLog.record(
        { userId, action: "broker_connection.revoked", entityType: "BrokerConnection", entityId: connection.id },
        tx,
      );
    });
  }

  /** Starts (or, if one's already running for today, no-ops onto) a
   * BrokerSyncWorkflow. Dedup is Temporal's own workflow-ID collision
   * handling, not application logic — see workflow-ids.ts. */
  async triggerSync(userId: string, connectionId: string): Promise<{ workflowId: string; alreadyRunning: boolean }> {
    const connection = await this.getOwnedConnection(userId, connectionId);
    if (connection.status !== "ACTIVE") {
      throw new ConflictException(`Broker connection is ${connection.status}, cannot sync.`);
    }

    const workflowId = buildSyncWorkflowId(connectionId, istDayKey(new Date()));

    if (await this.temporal.isRunning(workflowId)) {
      return { workflowId, alreadyRunning: true };
    }

    await this.temporal.getClient().workflow.start("brokerSyncWorkflow", {
      taskQueue: this.temporal.taskQueue,
      workflowId,
      args: [{ brokerConnectionId: connectionId, userId }],
    });

    return { workflowId, alreadyRunning: false };
  }

  async listAdjustments(
    userId: string,
    status?: "PENDING" | "ACCEPTED" | "REJECTED" | "AUTO_APPLIED",
  ): Promise<CorporateActionAdjustmentDto[]> {
    const adjustments = await this.prisma.corporateActionAdjustment.findMany({
      where: { userId, ...(status ? { status } : {}) },
      include: { corporateAction: true, trade: true },
      orderBy: { createdAt: "desc" },
    });

    return adjustments.map((a) => ({
      id: a.id,
      corporateActionId: a.corporateActionId,
      tradeId: a.tradeId,
      proposedQuantity: Number(a.proposedQuantity),
      proposedPrice: Number(a.proposedPrice),
      status: a.status,
      decidedAt: a.decidedAt?.toISOString() ?? null,
      createdAt: a.createdAt.toISOString(),
      corporateAction: {
        symbol: a.corporateAction.symbol,
        actionType: a.corporateAction.actionType,
        ratioFrom: a.corporateAction.ratioFrom,
        ratioTo: a.corporateAction.ratioTo,
        exDate: a.corporateAction.exDate.toISOString(),
      },
      trade: {
        symbol: a.trade.symbol,
        quantity: Number(a.trade.quantity),
        price: Number(a.trade.price),
        tradedAt: a.trade.tradedAt.toISOString(),
      },
    }));
  }

  /** Records the user's decision by SIGNALING the running
   * CorporateActionReconciliationWorkflow rather than writing the
   * decision straight to the DB — the workflow is what actually applies
   * an accepted adjustment to the trade, so it needs to be the one to
   * observe the decision (architecture doc §19: "Temporal signal for
   * user accept/reject"). This method's DB read is only for ownership
   * validation and to find the workflow ID; it does not itself flip
   * `status` on the adjustment row. */
  async decideAdjustment(
    userId: string,
    adjustmentId: string,
    decision: "ACCEPTED" | "REJECTED",
  ): Promise<void> {
    const adjustment = await this.prisma.corporateActionAdjustment.findUnique({
      where: { id: adjustmentId },
    });
    if (!adjustment) throw new NotFoundException("Adjustment not found.");
    if (adjustment.userId !== userId) throw new ForbiddenException();
    if (adjustment.status !== "PENDING") {
      throw new ConflictException(`Adjustment is already ${adjustment.status}.`);
    }

    const handle = this.temporal.getClient().workflow.getHandle(adjustment.workflowId);
    await handle.signal(USER_DECISION_SIGNAL_NAME, { adjustmentId, decision });

    await this.auditLog.record({
      userId,
      action: `corporate_action_adjustment.${decision.toLowerCase()}`,
      entityType: "CorporateActionAdjustment",
      entityId: adjustmentId,
    });
    await this.outbox.publish(`corporate_action_adjustment.${decision.toLowerCase()}`, {
      userId,
      adjustmentId,
    });
  }

  /**
   * Admin-only (RolesGuard on the controller). Replaces the "entered by
   * hand directly into the DB" workflow the README flagged — and closes
   * a bigger gap than just "no admin endpoint": nothing in the codebase
   * previously STARTED CorporateActionReconciliationWorkflow at all, so
   * even a hand-inserted row never actually produced adjustment
   * proposals for affected users. Creating the row and starting the
   * workflow happen together here so the two can't drift apart.
   */
  async createCorporateAction(adminUserId: string, dto: CreateCorporateActionDto): Promise<CorporateActionDto> {
    if (dto.actionType === "DIVIDEND" && dto.amountPerShare === undefined) {
      throw new BadRequestException("amountPerShare is required for a DIVIDEND corporate action.");
    }
    if (dto.actionType !== "DIVIDEND" && (dto.ratioFrom === undefined || dto.ratioTo === undefined)) {
      throw new BadRequestException(`ratioFrom and ratioTo are required for a ${dto.actionType} corporate action.`);
    }

    const action = await this.prisma.$transaction(async (tx) => {
      const created = await tx.corporateAction.create({
        data: {
          symbol: dto.symbol.toUpperCase(),
          actionType: dto.actionType,
          ratioFrom: dto.ratioFrom ?? null,
          ratioTo: dto.ratioTo ?? null,
          amountPerShare: dto.amountPerShare ?? null,
          exDate: new Date(dto.exDate),
          status: "DETECTED",
        },
      });
      await this.auditLog.record(
        {
          userId: adminUserId,
          action: "corporate_action.created",
          entityType: "CorporateAction",
          entityId: created.id,
          metadata: { symbol: created.symbol, actionType: created.actionType },
        },
        tx,
      );
      return created;
    });

    const workflowId = buildReconciliationWorkflowId(action.id);
    await this.temporal.getClient().workflow.start("corporateActionReconciliationWorkflow", {
      taskQueue: this.temporal.taskQueue,
      workflowId,
      args: [{ corporateActionId: action.id }],
    });

    return {
      id: action.id,
      symbol: action.symbol,
      actionType: action.actionType,
      ratioFrom: action.ratioFrom,
      ratioTo: action.ratioTo,
      amountPerShare: action.amountPerShare ? Number(action.amountPerShare) : null,
      exDate: action.exDate.toISOString(),
    };
  }

  async listCorporateActions(): Promise<CorporateActionDto[]> {
    const actions = await this.prisma.corporateAction.findMany({ orderBy: { exDate: "desc" } });
    return actions.map((action) => ({
      id: action.id,
      symbol: action.symbol,
      actionType: action.actionType,
      ratioFrom: action.ratioFrom,
      ratioTo: action.ratioTo,
      amountPerShare: action.amountPerShare ? Number(action.amountPerShare) : null,
      exDate: action.exDate.toISOString(),
    }));
  }

  private buildAuthPayload(broker: BrokerName, dto: CompleteBrokerConnectionDto): BrokerAuthPayload {
    switch (broker) {
      case "ZERODHA":
      case "UPSTOX":
        if (!dto.requestToken) {
          throw new BadRequestException(`requestToken is required to connect ${broker}.`);
        }
        return { kind: "oauth_code", code: dto.requestToken };
      case "ANGEL_ONE":
      case "FIVEPAISA":
        if (!dto.clientCode || !dto.password || !dto.totp) {
          throw new BadRequestException(
            `clientCode, password, and totp are all required to connect ${broker}.`,
          );
        }
        return { kind: "totp_login", clientCode: dto.clientCode, password: dto.password, totp: dto.totp };
      case "IIFL":
        if (!dto.secretKey) {
          throw new BadRequestException("secretKey is required to connect IIFL.");
        }
        return { kind: "secret_key", secretKey: dto.secretKey };
    }
  }

  private buildCredentials(broker: BrokerName): BrokerCredentials {
    switch (broker) {
      case "ZERODHA":
        return {
          broker,
          apiKey: this.config.getOrThrow<string>("ZERODHA_API_KEY"),
          apiSecret: this.config.getOrThrow<string>("ZERODHA_API_SECRET"),
        };
      case "UPSTOX":
        return {
          broker,
          clientId: this.config.getOrThrow<string>("UPSTOX_CLIENT_ID"),
          clientSecret: this.config.getOrThrow<string>("UPSTOX_CLIENT_SECRET"),
          redirectUri: this.config.getOrThrow<string>("UPSTOX_REDIRECT_URI"),
        };
      case "ANGEL_ONE":
        return { broker, apiKey: this.config.getOrThrow<string>("ANGEL_ONE_API_KEY") };
      case "FIVEPAISA":
        return { broker, appKey: this.config.getOrThrow<string>("FIVEPAISA_APP_KEY") };
      case "IIFL":
        return { broker, appKey: this.config.getOrThrow<string>("IIFL_APP_KEY") };
    }
  }

  private async getOwnedConnection(userId: string, connectionId: string) {
    const connection = await this.prisma.brokerConnection.findUnique({ where: { id: connectionId } });
    if (!connection || connection.userId !== userId) {
      throw new NotFoundException("Broker connection not found.");
    }
    return connection;
  }

  private toSummary(connection: {
    id: string;
    broker: BrokerName;
    status: "PENDING_AUTH" | "ACTIVE" | "AUTH_EXPIRED" | "REVOKED" | "ERROR";
    externalUserId: string | null;
    lastSyncedAt: Date | null;
    createdAt: Date;
  }): BrokerConnectionSummary {
    return {
      id: connection.id,
      broker: connection.broker,
      status: connection.status,
      externalUserId: connection.externalUserId,
      lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
      createdAt: connection.createdAt.toISOString(),
    };
  }
}
