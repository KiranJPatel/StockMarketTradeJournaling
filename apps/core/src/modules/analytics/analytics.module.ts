import { Module } from "@nestjs/common";
import { AnalyticsController } from "./analytics.controller";
import { AnalyticsService } from "./analytics.service";
import { DailySummaryCronService } from "./daily-summary-cron.service";

// PrismaService/RedisService come from the @Global() CommonModule
// (imported once in AppModule) — not redeclared here. See
// CommonModule's doc comment for why that matters beyond style.
@Module({
  controllers: [AnalyticsController],
  providers: [AnalyticsService, DailySummaryCronService],
})
export class AnalyticsModule {}
