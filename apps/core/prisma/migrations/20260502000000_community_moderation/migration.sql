-- Community leaderboard moderation — closes a gap the architecture
-- doc's community section left open (opt-in + k-anonymity as the
-- privacy gate, but nothing stopping an abusive handle beyond that).

ALTER TABLE "community_profiles" ADD COLUMN "banned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "community_profiles" ADD COLUMN "banned_reason" TEXT;

CREATE TYPE "CommunityReportStatus" AS ENUM ('PENDING', 'DISMISSED', 'ACTIONED');

CREATE TABLE "community_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reporter_user_id" UUID NOT NULL,
    "reported_user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "CommunityReportStatus" NOT NULL DEFAULT 'PENDING',
    "resolved_by_user_id" UUID,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT now(),

    CONSTRAINT "community_reports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "community_reports_status_created_at_idx" ON "community_reports"("status", "created_at");
CREATE INDEX "community_reports_reported_user_id_idx" ON "community_reports"("reported_user_id");
