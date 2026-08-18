import { randomUUID } from "node:crypto";
import { ExistingTradeForMatch } from "@stock-journal/domain-logic";
import { BrokerName, TradeSegment, TradeSide } from "@stock-journal/shared";
import { getPool } from "./db";

export interface BrokerConnectionRow {
  id: string;
  userId: string;
  broker: BrokerName;
  status: string;
  encryptedAccessToken: Buffer;
  accessTokenIv: Buffer;
  accessTokenAuthTag: Buffer;
  wrappedDataKey: Buffer;
  kmsKeyId: string;
}

export async function getBrokerConnection(id: string): Promise<BrokerConnectionRow | null> {
  const result = await getPool().query(
    `SELECT id, user_id, broker, status, encrypted_access_token, access_token_iv,
            access_token_auth_tag, wrapped_data_key, kms_key_id
     FROM broker_connections WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    broker: row.broker as BrokerName,
    status: row.status,
    encryptedAccessToken: row.encrypted_access_token,
    accessTokenIv: row.access_token_iv,
    accessTokenAuthTag: row.access_token_auth_tag,
    wrappedDataKey: row.wrapped_data_key,
    kmsKeyId: row.kms_key_id,
  };
}

export async function markConnectionSynced(id: string): Promise<void> {
  await getPool().query(`UPDATE broker_connections SET last_synced_at = now() WHERE id = $1`, [id]);
}

export async function createSyncRun(params: {
  brokerConnectionId: string;
  userId: string;
  workflowId: string;
}): Promise<string> {
  const id = randomUUID();
  await getPool().query(
    `INSERT INTO sync_runs (id, broker_connection_id, user_id, workflow_id, status)
     VALUES ($1, $2, $3, $4, 'RUNNING')
     ON CONFLICT (workflow_id) DO NOTHING`,
    [id, params.brokerConnectionId, params.userId, params.workflowId],
  );
  // ON CONFLICT DO NOTHING means a Temporal replay of this activity
  // (should never happen mid-activity, but workflow-level retries that
  // re-run this activity from scratch are possible) won't create a
  // second row for the same workflow — re-select to get the row that
  // actually exists either way.
  const existing = await getPool().query(`SELECT id FROM sync_runs WHERE workflow_id = $1`, [
    params.workflowId,
  ]);
  return existing.rows[0].id as string;
}

export async function finalizeSyncRun(params: {
  syncRunId: string;
  status: "SUCCEEDED" | "FAILED";
  tradesFetched?: number;
  tradesInserted?: number;
  tradesUpdated?: number;
  tradesSkipped?: number;
  errorMessage?: string;
}): Promise<void> {
  await getPool().query(
    `UPDATE sync_runs
     SET status = $2, trades_fetched = COALESCE($3, trades_fetched),
         trades_inserted = COALESCE($4, trades_inserted),
         trades_updated = COALESCE($5, trades_updated),
         trades_skipped = COALESCE($6, trades_skipped),
         error_message = $7, finished_at = now()
     WHERE id = $1`,
    [
      params.syncRunId,
      params.status,
      params.tradesFetched ?? null,
      params.tradesInserted ?? null,
      params.tradesUpdated ?? null,
      params.tradesSkipped ?? null,
      params.errorMessage ?? null,
    ],
  );
}

export async function getExistingTradesForMatch(
  userId: string,
  from: Date,
  to: Date,
): Promise<ExistingTradeForMatch[]> {
  const result = await getPool().query(
    `SELECT id, symbol, segment, side, quantity, price, traded_at, source, external_trade_id
     FROM trades
     WHERE user_id = $1 AND traded_at BETWEEN $2 AND $3`,
    [userId, from, to],
  );
  return result.rows.map((row) => ({
    id: row.id,
    symbol: row.symbol,
    segment: row.segment as TradeSegment,
    side: row.side as TradeSide,
    quantity: Number(row.quantity),
    price: Number(row.price),
    tradedAt: (row.traded_at as Date).toISOString(),
    source: row.source,
    externalTradeId: row.external_trade_id,
  }));
}

export interface BrokerTradeToInsert {
  userId: string;
  brokerConnectionId: string;
  externalTradeId: string;
  symbol: string;
  segment: TradeSegment;
  side: TradeSide;
  quantity: number;
  price: number;
  tradedAt: string;
}

export async function insertBrokerTrade(trade: BrokerTradeToInsert): Promise<void> {
  await getPool().query(
    `INSERT INTO trades (id, user_id, symbol, segment, side, quantity, price, fees,
                          traded_at, source, external_trade_id, broker_connection_id, updated_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 0, $7, 'BROKER_SYNC', $8, $9, now())`,
    [
      trade.userId,
      trade.symbol,
      trade.segment,
      trade.side,
      trade.quantity,
      trade.price,
      trade.tradedAt,
      trade.externalTradeId,
      trade.brokerConnectionId,
    ],
  );
}

/** Applies the conflict-resolution CLAIM_MANUAL_TRADE outcome: an
 * existing manual/CSV row gets updated in place to point at the broker
 * source, keeping its `id` (and therefore any linked journal entries)
 * intact — see resolve-trade.ts's module doc for the full rationale. */
export async function claimTradeAsBrokerSynced(params: {
  tradeId: string;
  userId: string;
  brokerConnectionId: string;
  externalTradeId: string;
  quantity: number;
  price: number;
}): Promise<void> {
  await getPool().query(
    `UPDATE trades
     SET source = 'BROKER_SYNC', external_trade_id = $3, broker_connection_id = $4,
         quantity = $5, price = $6, updated_at = now()
     WHERE id = $1 AND user_id = $2`,
    [
      params.tradeId,
      params.userId,
      params.externalTradeId,
      params.brokerConnectionId,
      params.quantity,
      params.price,
    ],
  );
}

export async function recordAuditLog(params: {
  userId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await getPool().query(
    `INSERT INTO audit_log (id, user_id, action, entity_type, entity_id, metadata)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)`,
    [params.userId, params.action, params.entityType, params.entityId, params.metadata ?? null],
  );
}

/**
 * Writes directly to the SAME outbox_events table apps/core's
 * OutboxService/OutboxDispatcherService use (see
 * apps/core/src/common/outbox/) — the transactional-outbox pattern isn't
 * apps/core-specific, it's whichever process makes a domain change that
 * should notify the rest of the system. apps/core's dispatcher polls
 * ALL pending rows regardless of which process inserted them, so a
 * broker sync completing here can trigger a notification handled
 * entirely in apps/core without those two processes needing to know
 * about each other beyond sharing a database.
 */
export async function publishOutboxEvent(
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await getPool().query(
    `INSERT INTO outbox_events (id, event_type, payload) VALUES (gen_random_uuid(), $1, $2)`,
    [eventType, JSON.stringify(payload)],
  );
}
