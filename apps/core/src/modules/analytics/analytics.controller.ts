import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { CurrentUser, AuthenticatedUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { AnalyticsService } from "./analytics.service";
import { AnalyticsOverviewQueryDto } from "./dto/analytics.dto";

@Controller("analytics")
@UseGuards(JwtAuthGuard)
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get("overview")
  getOverview(@CurrentUser() user: AuthenticatedUser, @Query() query: AnalyticsOverviewQueryDto) {
    return this.analytics.getOverview(user.userId, query.from, query.to);
  }

  @Get("deep-dive")
  getDeepDive(@CurrentUser() user: AuthenticatedUser, @Query() query: AnalyticsOverviewQueryDto) {
    return this.analytics.getDeepDive(user.userId, query.from, query.to);
  }
}
