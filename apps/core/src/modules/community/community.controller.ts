import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, CurrentUser } from "../../common/decorators/current-user.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { CommunityService } from "./community.service";
import {
  BanReportedUserDto,
  CreateCommunityReportDto,
  ListCommunityReportsQueryDto,
  UpsertCommunityProfileDto,
} from "./dto/community.dto";

@Controller("community")
export class CommunityController {
  constructor(private readonly community: CommunityService) {}

  @Get("profile")
  @UseGuards(JwtAuthGuard)
  getProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.community.getProfile(user.userId);
  }

  @Post("profile")
  @UseGuards(JwtAuthGuard)
  upsertProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpsertCommunityProfileDto) {
    return this.community.upsertProfile(user.userId, dto);
  }

  /** Deliberately no JwtAuthGuard — a leaderboard of opted-in handles is
   * meant to be publicly viewable (that's the point of opting in), and
   * gating it behind auth wouldn't add any real privacy protection on
   * top of what opt-in + k-anonymity + not-banned already provide. */
  @Get("leaderboard")
  getLeaderboard() {
    return this.community.getLeaderboard();
  }

  /** Any authenticated user can file a report — this is the
   * "moderation" half of opt-in + k-anonymity, the piece the
   * architecture doc's community section left open. */
  @Post("reports")
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  async reportUser(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCommunityReportDto): Promise<void> {
    await this.community.reportUser(user.userId, dto);
  }

  @Get("admin/reports")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  listReports(@Query() query: ListCommunityReportsQueryDto) {
    return this.community.listReports(query.status);
  }

  @Post("admin/reports/:id/ban")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  @HttpCode(HttpStatus.NO_CONTENT)
  async banReportedUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() dto: BanReportedUserDto,
  ): Promise<void> {
    await this.community.resolveReportAsBan(user.userId, id, dto.bannedReason);
  }

  @Post("admin/reports/:id/dismiss")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  @HttpCode(HttpStatus.NO_CONTENT)
  async dismissReport(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.community.dismissReport(user.userId, id);
  }
}
