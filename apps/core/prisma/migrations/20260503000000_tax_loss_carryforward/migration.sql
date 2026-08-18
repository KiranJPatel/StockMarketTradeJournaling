-- Loss set-off and carryforward (Income Tax Act sections 70-74) — see
-- modules/tax/business-logic/loss-carryforward.ts for the full
-- explanation of what this models and the NOT-TAX-ADVICE caveat.

CREATE TYPE "LossType" AS ENUM ('STCL', 'LTCL', 'SPECULATIVE', 'NON_SPECULATIVE');

CREATE TABLE "tax_loss_carryforwards" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "loss_type" "LossType" NOT NULL,
    "incurred_assessment_year" TEXT NOT NULL,
    "original_amount" DECIMAL(18,4) NOT NULL,
    "remaining_amount" DECIMAL(18,4) NOT NULL,
    "source_report_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tax_loss_carryforwards_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "tax_loss_carryforwards_user_id_loss_type_remaining_amount_idx"
  ON "tax_loss_carryforwards"("user_id", "loss_type", "remaining_amount");

ALTER TABLE "tax_loss_carryforwards"
  ADD CONSTRAINT "tax_loss_carryforwards_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "tax_loss_carryforwards"
  ADD CONSTRAINT "tax_loss_carryforwards_source_report_id_fkey"
  FOREIGN KEY ("source_report_id") REFERENCES "tax_reports"("id") ON DELETE SET NULL ON UPDATE CASCADE;
