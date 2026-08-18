import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditLogService } from "../../common/audit-log.service";
import { PrismaService } from "../../common/prisma.service";
import { buildLeaderboard, LeaderboardCandidate, LeaderboardEntry } from "./business-logic/leaderboard";
import { CreateCommunityReportDto, UpsertCommunityProfileDto } from "./dto/community.dto";

const DEFAULT_LEADERBOARD_WINDOW_DAYS = 90;

@Injectable()
export class CommunityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  async getProfile(userId: string) {
    return this.prisma.communityProfile.findUnique({ where: { userId } });
  }

  /** Deliberately never touches `banned`/`bannedReason` here — a banned
   * user re-submitting this (even with optedIn: true) does NOT lift
   * their own ban. Only resolveReportAsBan/the admin path sets that
   * field, and only dismissReport-adjacent admin action would ever
   * clear it (see this class's own doc comments on those methods). */
  async upsertProfile(userId: string, dto: UpsertCommunityProfileDto) {
    const existingHandle = await this.prisma.communityProfile.findUnique({ where: { handle: dto.handle } });
    if (existingHandle && existingHandle.userId !== userId) {
      throw new ConflictException("That handle is already taken.");
    }

    return this.prisma.communityProfile.upsert({
      where: { userId },
      create: { userId, handle: dto.handle, optedIn: dto.optedIn ?? false },
      update: { handle: dto.handle, ...(dto.optedIn !== undefined ? { optedIn: dto.optedIn } : {}) },
    });
  }

  /**
   * Leaderboard candidates come from DailySummary (Phase 3's
   * pre-aggregation) — each opted-in user's per-day totalPnl over the
   * window IS the "dailyReturns" series the risk-adjusted scoring needs,
   * so this reuses that data directly rather than recomputing anything
   * from raw trades. Only opted-in, NOT-banned CommunityProfile rows are
   * even queried — banned is checked here at the source query, not
   * filtered out after the fact, so a banned handle can never leak into
   * buildLeaderboard's k-anonymity computation even indirectly (e.g. via
   * its anonymized denominator). buildLeaderboard's k-anonymity gate is
   * a second, independent check on top of both opt-in and not-banned —
   * see that function's doc.
   */
  async getLeaderboard(from?: Date, to?: Date): Promise<LeaderboardEntry[]> {
    const rangeTo = to ?? new Date();
    const rangeFrom = from ?? new Date(rangeTo.getTime() - DEFAULT_LEADERBOARD_WINDOW_DAYS * 86_400_000);

    const optedInProfiles = await this.prisma.communityProfile.findMany({
      where: { optedIn: true, banned: false },
    });
    if (optedInProfiles.length === 0) return [];

    const summaries = await this.prisma.dailySummary.findMany({
      where: {
        userId: { in: optedInProfiles.map((p) => p.userId) },
        date: { gte: rangeFrom, lte: rangeTo },
      },
    });

    const returnsByUser = new Map<string, number[]>();
    for (const summary of summaries) {
      const list = returnsByUser.get(summary.userId) ?? [];
      list.push(Number(summary.totalPnl));
      returnsByUser.set(summary.userId, list);
    }

    const candidates: LeaderboardCandidate[] = optedInProfiles.map((profile) => ({
      userId: profile.userId,
      handle: profile.handle,
      dailyReturns: returnsByUser.get(profile.userId) ?? [],
    }));

    return buildLeaderboard(candidates);
  }

  /**
   * Moderation for the opt-in leaderboard (architecture doc's community
   * section named opt-in + k-anonymity as the privacy gate, but nothing
   * beyond that — a real gap this closes: opting in doesn't stop
   * someone choosing an abusive handle). Any authenticated user can
   * file a report; resolving one is admin-only (RolesGuard, on the
   * controller).
   */
  async reportUser(reporterUserId: string, dto: CreateCommunityReportDto): Promise<void> {
    if (reporterUserId === dto.reportedUserId) {
      throw new BadRequestException("You can't report your own profile.");
    }

    const reportedProfile = await this.prisma.communityProfile.findUnique({
      where: { userId: dto.reportedUserId },
    });
    if (!reportedProfile) {
      throw new NotFoundException("No community profile exists for that user.");
    }

    await this.prisma.communityReport.create({
      data: { reporterUserId, reportedUserId: dto.reportedUserId, reason: dto.reason },
    });
  }

  async listReports(status?: "PENDING" | "DISMISSED" | "ACTIONED") {
    return this.prisma.communityReport.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: "desc" },
    });
  }

  /** Bans the REPORTED user's profile (excluded from getLeaderboard
   * immediately, regardless of their own optedIn value — see that
   * method's doc comment) and marks the report ACTIONED, in one
   * transaction so the two can't drift apart. Audit-logged like every
   * other admin action in this codebase. */
  async resolveReportAsBan(adminUserId: string, reportId: string, bannedReason: string): Promise<void> {
    const report = await this.getOpenReportOrThrow(reportId);

    await this.prisma.$transaction(async (tx) => {
      await tx.communityProfile.update({
        where: { userId: report.reportedUserId },
        data: { banned: true, bannedReason },
      });
      await tx.communityReport.update({
        where: { id: reportId },
        data: { status: "ACTIONED", resolvedByUserId: adminUserId, resolvedAt: new Date() },
      });
      await this.auditLog.record(
        {
          userId: adminUserId,
          action: "community_report.actioned_ban",
          entityType: "CommunityProfile",
          entityId: report.reportedUserId,
          metadata: { reportId, bannedReason },
        },
        tx,
      );
    });
  }

  /** Resolves a report WITHOUT banning — e.g. a report that turns out
   * to be unfounded, or duplicate. Does not touch the reported profile
   * at all. */
  async dismissReport(adminUserId: string, reportId: string): Promise<void> {
    await this.getOpenReportOrThrow(reportId);

    await this.prisma.$transaction(async (tx) => {
      await tx.communityReport.update({
        where: { id: reportId },
        data: { status: "DISMISSED", resolvedByUserId: adminUserId, resolvedAt: new Date() },
      });
      await this.auditLog.record(
        { userId: adminUserId, action: "community_report.dismissed", entityType: "CommunityReport", entityId: reportId },
        tx,
      );
    });
  }

  private async getOpenReportOrThrow(reportId: string) {
    const report = await this.prisma.communityReport.findUnique({ where: { id: reportId } });
    if (!report) throw new NotFoundException("Report not found.");
    if (report.status !== "PENDING") {
      throw new ConflictException(`Report is already ${report.status}.`);
    }
    return report;
  }
}
