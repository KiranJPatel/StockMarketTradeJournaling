-- Phase 2: broker sync, corporate action reconciliation, audit log, and
-- the transactional outbox. Hand-authored for the same reason as the
-- Phase 1 init migration: none of the mechanisms below strictly require
-- hand-authoring on their own (no PARTITION BY here), but this migration
-- also needs to ALTER a column on the partitioned `trades` table, and
-- adds DB-level triggers for audit_log immutability, so it's kept
-- consistent with the Phase 1 workflow rather than half-generated.

-- Phase 1 defined trades.broker_connection_id as TEXT before broker_
-- connections existed. Fix the type so the FK below is well-typed instead
-- of relying on implicit TEXT<->UUID casts at every query site.
ALTER TABLE "trades"
  ALTER COLUMN "broker_connection_id" TYPE UUID USING "broker_connection_id"::uuid;

-- CreateEnum
CREATE TYPE "BrokerName" AS ENUM ('ZERODHA');
CREATE TYPE "BrokerConnectionStatus" AS ENUM ('PENDING_AUTH', 'ACTIVE', 'AUTH_EXPIRED', 'REVOKED', 'ERROR');
CREATE TYPE "SyncRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE "CorporateActionType" AS ENUM ('SPLIT', 'BONUS', 'DIVIDEND');
CREATE TYPE "CorporateActionStatus" AS ENUM ('DETECTED', 'PROCESSING', 'COMPLETED');
CREATE TYPE "AdjustmentStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'AUTO_APPLIED');
CREATE TYPE "OutboxEventStatus" AS ENUM ('PENDING', 'DISPATCHED', 'FAILED');

-- CreateTable: broker_connections
CREATE TABLE "broker_connections" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "broker" "BrokerName" NOT NULL,
    "status" "BrokerConnectionStatus" NOT NULL DEFAULT 'PENDING_AUTH',
    "encrypted_access_token" BYTEA,
    "access_token_iv" BYTEA,
    "access_token_auth_tag" BYTEA,
    "encrypted_refresh_token" BYTEA,
    "refresh_token_iv" BYTEA,
    "refresh_token_auth_tag" BYTEA,
    "wrapped_data_key" BYTEA,
    "kms_key_id" TEXT,
    "external_user_id" TEXT,
    "last_synced_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "broker_connections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "broker_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "broker_connections_user_id_broker_key" ON "broker_connections"("user_id", "broker");
CREATE INDEX "broker_connections_user_id_idx" ON "broker_connections"("user_id");

-- Now that broker_connections exists, wire up the trades FK.
ALTER TABLE "trades"
  ADD CONSTRAINT "trades_broker_connection_id_fkey"
  FOREIGN KEY ("broker_connection_id") REFERENCES "broker_connections"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable: sync_runs
CREATE TABLE "sync_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "broker_connection_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "workflow_id" TEXT NOT NULL,
    "status" "SyncRunStatus" NOT NULL DEFAULT 'RUNNING',
    "trades_fetched" INTEGER NOT NULL DEFAULT 0,
    "trades_inserted" INTEGER NOT NULL DEFAULT 0,
    "trades_updated" INTEGER NOT NULL DEFAULT 0,
    "trades_skipped" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "sync_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sync_runs_broker_connection_id_fkey" FOREIGN KEY ("broker_connection_id") REFERENCES "broker_connections"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "sync_runs_workflow_id_key" ON "sync_runs"("workflow_id");
CREATE INDEX "sync_runs_broker_connection_id_started_at_idx" ON "sync_runs"("broker_connection_id", "started_at");

-- CreateTable: corporate_actions
CREATE TABLE "corporate_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "symbol" TEXT NOT NULL,
    "action_type" "CorporateActionType" NOT NULL,
    "ratio_from" INTEGER,
    "ratio_to" INTEGER,
    "amount_per_share" DECIMAL(18,4),
    "ex_date" TIMESTAMP(3) NOT NULL,
    "status" "CorporateActionStatus" NOT NULL DEFAULT 'DETECTED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "corporate_actions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "corporate_actions_symbol_ex_date_idx" ON "corporate_actions"("symbol", "ex_date");

-- CreateTable: corporate_action_adjustments
CREATE TABLE "corporate_action_adjustments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "corporate_action_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "trade_id" UUID NOT NULL,
    "workflow_id" TEXT NOT NULL,
    "proposed_quantity" DECIMAL(18,4) NOT NULL,
    "proposed_price" DECIMAL(18,4) NOT NULL,
    "status" "AdjustmentStatus" NOT NULL DEFAULT 'PENDING',
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "corporate_action_adjustments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "corporate_action_adjustments_corporate_action_id_fkey" FOREIGN KEY ("corporate_action_id") REFERENCES "corporate_actions"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "corporate_action_adjustments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    -- Composite FK against trades' partitioned PK, same pattern/reason as
    -- journal_entries: DB-enforced, an adjustment cannot point at a trade
    -- belonging to a different user than the adjustment's own user_id.
    CONSTRAINT "corporate_action_adjustments_trade_fkey" FOREIGN KEY ("trade_id", "user_id") REFERENCES "trades"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "corporate_action_adjustments_corporate_action_id_trade_id_key" ON "corporate_action_adjustments"("corporate_action_id", "trade_id");
CREATE INDEX "corporate_action_adjustments_user_id_status_idx" ON "corporate_action_adjustments"("user_id", "status");

-- CreateTable: audit_log
CREATE TABLE "audit_log" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "audit_log_user_id_created_at_idx" ON "audit_log"("user_id", "created_at");
CREATE INDEX "audit_log_entity_type_entity_id_idx" ON "audit_log"("entity_type", "entity_id");

-- Enforce immutability at the DB level, not just service-layer
-- convention: no UPDATE or DELETE against audit_log, ever, from any role.
CREATE OR REPLACE FUNCTION audit_log_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log rows are immutable: % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update
  BEFORE UPDATE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_mutation();

CREATE TRIGGER audit_log_no_delete
  BEFORE DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION audit_log_block_mutation();

-- CreateTable: outbox_events
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "event_type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxEventStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMP(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "outbox_events_status_created_at_idx" ON "outbox_events"("status", "created_at");
