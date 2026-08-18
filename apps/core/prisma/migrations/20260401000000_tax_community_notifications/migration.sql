-- Phase 4: tax module (versioned rulesets, immutable report snapshots,
-- contract note reconciliation), community (opt-in leaderboard),
-- notifications (multi-channel, outbox-driven).

-- CreateEnum
CREATE TYPE "TaxReportStatus" AS ENUM ('GENERATING', 'READY', 'FAILED');
CREATE TYPE "ContractNoteMatchStatus" AS ENUM ('PENDING', 'MATCHED', 'DISCREPANCY', 'UNMATCHED');
CREATE TYPE "NotificationChannelType" AS ENUM ('EMAIL', 'WEB_PUSH', 'TELEGRAM');
CREATE TYPE "NotificationStatus" AS ENUM ('SENT', 'FAILED');

-- CreateTable: tax_rulesets
CREATE TABLE "tax_rulesets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "assessment_year" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "stcg_rate_pct" DECIMAL(5,2) NOT NULL,
    "ltcg_rate_pct" DECIMAL(5,2) NOT NULL,
    "ltcg_exemption_threshold" DECIMAL(18,4) NOT NULL,
    "equity_holding_period_months" INTEGER NOT NULL DEFAULT 12,
    "tax_audit_turnover_threshold" DECIMAL(18,4) NOT NULL,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tax_rulesets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tax_rulesets_assessment_year_version_key" ON "tax_rulesets"("assessment_year", "version");

-- CreateTable: tax_reports
CREATE TABLE "tax_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "assessment_year" TEXT NOT NULL,
    "tax_ruleset_id" UUID NOT NULL,
    "status" "TaxReportStatus" NOT NULL DEFAULT 'GENERATING',
    "speculative_income" DECIMAL(18,4),
    "non_speculative_income" DECIMAL(18,4),
    "short_term_capital_gains" DECIMAL(18,4),
    "long_term_capital_gains" DECIMAL(18,4),
    "fno_turnover" DECIMAL(18,4),
    "audit_applicable" BOOLEAN,
    "report_data" JSONB,
    "error_message" TEXT,
    "generated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tax_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "tax_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "tax_reports_tax_ruleset_id_fkey" FOREIGN KEY ("tax_ruleset_id") REFERENCES "tax_rulesets"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "tax_reports_user_id_assessment_year_idx" ON "tax_reports"("user_id", "assessment_year");

-- CreateTable: contract_note_entries
CREATE TABLE "contract_note_entries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "trade_date" DATE NOT NULL,
    "symbol" TEXT NOT NULL,
    "side" "TradeSide" NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "price" DECIMAL(18,4) NOT NULL,
    "fees" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "match_status" "ContractNoteMatchStatus" NOT NULL DEFAULT 'PENDING',
    "matched_trade_id" UUID,
    "discrepancy_details" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contract_note_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "contract_note_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    -- Composite FK against trades' partitioned PK — same DB-enforced
    -- ownership guarantee used throughout this schema. NULL
    -- matched_trade_id (PENDING/UNMATCHED rows) skips validation under
    -- MATCH SIMPLE, same as journal_entries' optional trade link.
    CONSTRAINT "contract_note_entries_trade_fkey" FOREIGN KEY ("matched_trade_id", "user_id") REFERENCES "trades"("id", "user_id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "contract_note_entries_user_id_trade_date_idx" ON "contract_note_entries"("user_id", "trade_date");

-- CreateTable: community_profiles
CREATE TABLE "community_profiles" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "handle" TEXT NOT NULL,
    "opted_in" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "community_profiles_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "community_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "community_profiles_user_id_key" ON "community_profiles"("user_id");
CREATE UNIQUE INDEX "community_profiles_handle_key" ON "community_profiles"("handle");

-- CreateTable: notification_preferences
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "email_enabled" BOOLEAN NOT NULL DEFAULT true,
    "web_push_enabled" BOOLEAN NOT NULL DEFAULT false,
    "telegram_enabled" BOOLEAN NOT NULL DEFAULT false,
    "telegram_chat_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "notification_preferences_user_id_key" ON "notification_preferences"("user_id");

-- CreateTable: push_subscriptions
CREATE TABLE "push_subscriptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh_key" TEXT NOT NULL,
    "auth_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "push_subscriptions_user_id_endpoint_key" ON "push_subscriptions"("user_id", "endpoint");

-- CreateTable: notification_log
CREATE TABLE "notification_log" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "channel" "NotificationChannelType" NOT NULL,
    "event_type" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "error_message" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "notification_log_user_id_created_at_idx" ON "notification_log"("user_id", "created_at");
