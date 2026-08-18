-- Phase 4 hardening pass: closes several gaps the README's "Known gaps"
-- section flagged — no RBAC at all (blocking admin endpoints for tax
-- rulesets / corporate actions), no refresh-token revocation ("sign out
-- everywhere"), no email verification on signup, and an outbox
-- dispatcher that isn't safe to run more than one instance of.

-- RBAC: user / support / admin roles.
CREATE TYPE "Role" AS ENUM ('USER', 'SUPPORT', 'ADMIN');

ALTER TABLE "users" ADD COLUMN "role" "Role" NOT NULL DEFAULT 'USER';

-- Refresh-token revocation: see User.tokenVersion's doc comment in
-- schema.prisma for the full mechanism.
ALTER TABLE "users" ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;

-- Email verification.
ALTER TABLE "users" ADD COLUMN "email_verified" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN "email_verification_token_hash" TEXT;
ALTER TABLE "users" ADD COLUMN "email_verification_expires_at" TIMESTAMP(3);

CREATE UNIQUE INDEX "users_email_verification_token_hash_key"
  ON "users"("email_verification_token_hash");

-- Outbox dispatcher atomic claim (horizontal-scaling safety) — see
-- OutboxDispatcherService.claimBatch. The new enum value is added last
-- and used by no other statement in this file — Postgres disallows an
-- ALTER TYPE ... ADD VALUE from being used in the same transaction that
-- added it.
ALTER TABLE "outbox_events" ADD COLUMN "claimed_at" TIMESTAMP(3);
ALTER TYPE "OutboxEventStatus" ADD VALUE 'DISPATCHING';
