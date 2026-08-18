import { ApplicationFailure } from "@temporalio/activity";
import { IncomingBrokerTrade, resolveBatch } from "@stock-journal/domain-logic";
import * as repo from "../infra/broker-repository";
import { getEncryptionService } from "../infra/crypto";
import { getBrokerAdapter, getBrokerCircuitBreaker } from "../infra/broker-registry";

export interface BrokerSyncActivityInput {
  brokerConnectionId: string;
  userId: string;
  workflowId: string;
}

export async function createSyncRunActivity(input: BrokerSyncActivityInput): Promise<{ syncRunId: string }> {
  const syncRunId = await repo.createSyncRun({
    brokerConnectionId: input.brokerConnectionId,
    userId: input.userId,
    workflowId: input.workflowId,
  });
  return { syncRunId };
}

/**
 * The one place in the entire system a broker access token is decrypted
 * to plaintext (architecture doc §22). It exists only in this function's
 * local scope for the duration of the `fetchTrades` call — never
 * returned from this activity, never logged, never passed to another
 * activity. If you're tempted to return `accessToken` from this function
 * to avoid a second decrypt elsewhere, don't — decrypt again in that call
 * site instead, so the boundary stays "exactly one activity, one call."
 */
export async function fetchTradesFromBrokerActivity(
  input: BrokerSyncActivityInput,
): Promise<{ trades: IncomingBrokerTrade[] }> {
  const connection = await repo.getBrokerConnection(input.brokerConnectionId);
  if (!connection) {
    throw ApplicationFailure.nonRetryable(`Broker connection ${input.brokerConnectionId} not found`);
  }
  if (connection.status !== "ACTIVE") {
    throw ApplicationFailure.nonRetryable(
      `Broker connection ${input.brokerConnectionId} is ${connection.status}, not ACTIVE`,
    );
  }

  const accessToken = await getEncryptionService().decryptField(
    {
      ciphertext: connection.encryptedAccessToken,
      iv: connection.accessTokenIv,
      authTag: connection.accessTokenAuthTag,
      wrappedDataKey: connection.wrappedDataKey,
    },
    connection.kmsKeyId,
  );

  const now = new Date();
  const from = new Date(now);
  from.setDate(from.getDate() - 1);
  // For Zerodha specifically, see KiteTradeRaw's doc comment: Kite's
  // /trades endpoint only ever returns the current session's fills no
  // matter what window is requested, so this `from` bound is a
  // best-effort filter applied to whatever comes back rather than a real
  // historical query capability there. Other brokers' adapters honor the
  // window more literally — this bound is a reasonable default across
  // all of them regardless (a sync run only needs "since last time").

  const breaker = getBrokerCircuitBreaker(connection.broker);
  const adapter = getBrokerAdapter(connection.broker);
  const fetchedTrades = await breaker.execute(() => adapter.fetchTrades(accessToken, { from, to: now }));

  return {
    trades: fetchedTrades.map((t) => ({
      externalTradeId: t.externalTradeId,
      symbol: t.symbol,
      segment: t.segment,
      side: t.side,
      quantity: t.quantity,
      price: t.price,
      tradedAt: t.tradedAt,
    })),
  };
}

export interface ResolveAndPersistInput {
  userId: string;
  brokerConnectionId: string;
  trades: IncomingBrokerTrade[];
}

export interface ResolveAndPersistResult {
  inserted: number;
  updated: number;
  skipped: number;
}

/** Applies the conflict-resolution rule (packages/domain-logic's
 * resolveBatch) to every fetched trade and persists the outcome. Widens
 * the existing-trade candidate window by a day on each side of the
 * fetched trades' date range as slack for the "same calendar day" match
 * rule near midnight boundaries. */
export async function resolveAndPersistTradesActivity(
  input: ResolveAndPersistInput,
): Promise<ResolveAndPersistResult> {
  if (input.trades.length === 0) return { inserted: 0, updated: 0, skipped: 0 };

  const tradedTimes = input.trades.map((t) => new Date(t.tradedAt).getTime());
  const existing = await repo.getExistingTradesForMatch(
    input.userId,
    new Date(Math.min(...tradedTimes) - 86_400_000),
    new Date(Math.max(...tradedTimes) + 86_400_000),
  );

  const resolutions = resolveBatch(input.trades, existing);

  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  for (const { incoming, resolution } of resolutions) {
    if (resolution.action === "SKIP_ALREADY_SYNCED") {
      skipped += 1;
      continue;
    }
    if (resolution.action === "CLAIM_MANUAL_TRADE") {
      await repo.claimTradeAsBrokerSynced({
        tradeId: resolution.existingTradeId,
        userId: input.userId,
        brokerConnectionId: input.brokerConnectionId,
        externalTradeId: incoming.externalTradeId,
        quantity: incoming.quantity,
        price: incoming.price,
      });
      updated += 1;
      continue;
    }
    await repo.insertBrokerTrade({
      userId: input.userId,
      brokerConnectionId: input.brokerConnectionId,
      externalTradeId: incoming.externalTradeId,
      symbol: incoming.symbol,
      segment: incoming.segment,
      side: incoming.side,
      quantity: incoming.quantity,
      price: incoming.price,
      tradedAt: incoming.tradedAt,
    });
    inserted += 1;
  }

  await repo.markConnectionSynced(input.brokerConnectionId);
  await repo.recordAuditLog({
    userId: input.userId,
    action: "broker_sync.completed",
    entityType: "BrokerConnection",
    entityId: input.brokerConnectionId,
    metadata: { inserted, updated, skipped },
  });
  await repo.publishOutboxEvent("broker_sync.completed", {
    userId: input.userId,
    brokerConnectionId: input.brokerConnectionId,
    inserted,
    updated,
    skipped,
  });

  return { inserted, updated, skipped };
}

export interface FinalizeSyncRunInput {
  syncRunId: string;
  status: "SUCCEEDED" | "FAILED";
  tradesFetched?: number;
  tradesInserted?: number;
  tradesUpdated?: number;
  tradesSkipped?: number;
  errorMessage?: string;
}

export async function finalizeSyncRunActivity(input: FinalizeSyncRunInput): Promise<void> {
  await repo.finalizeSyncRun(input);
}
