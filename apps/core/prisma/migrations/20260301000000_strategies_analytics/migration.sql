-- Phase 3: strategies (F&O leg grouping), and daily_summaries
-- pre-aggregation. Hand-authored for consistency with the Phase 1/2
-- migrations even though nothing here strictly requires it (no
-- PARTITION BY, no ALTER on the partitioned table) — kept in the same
-- workflow so there's one story for "how migrations get made" in this
-- repo, not two depending on whether Prisma could have generated it.

-- CreateTable: strategies
CREATE TABLE "strategies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "underlying" TEXT NOT NULL,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "strategies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "strategies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "strategies_user_id_underlying_idx" ON "strategies"("user_id", "underlying");

-- CreateTable: strategy_legs
CREATE TABLE "strategy_legs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "strategy_id" UUID NOT NULL,
    "trade_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "strategy_legs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "strategy_legs_strategy_id_fkey" FOREIGN KEY ("strategy_id") REFERENCES "strategies"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    -- Composite FK against trades' partitioned PK — same DB-enforced
    -- ownership guarantee as journal_entries/corporate_action_adjustments.
    CONSTRAINT "strategy_legs_trade_fkey" FOREIGN KEY ("trade_id", "user_id") REFERENCES "trades"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- A trade can be a leg of at most one strategy.
CREATE UNIQUE INDEX "strategy_legs_trade_id_key" ON "strategy_legs"("trade_id");
CREATE INDEX "strategy_legs_strategy_id_idx" ON "strategy_legs"("strategy_id");

-- CreateTable: daily_summaries
CREATE TABLE "daily_summaries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "total_pnl" DECIMAL(18,4) NOT NULL,
    "total_fees" DECIMAL(18,4) NOT NULL,
    "win_pnl" DECIMAL(18,4) NOT NULL,
    "loss_pnl" DECIMAL(18,4) NOT NULL,
    "capital_deployed" DECIMAL(18,4) NOT NULL,
    "closed_trades" INTEGER NOT NULL,
    "win_count" INTEGER NOT NULL,
    "loss_count" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "daily_summaries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "daily_summaries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "daily_summaries_user_id_date_key" ON "daily_summaries"("user_id", "date");
