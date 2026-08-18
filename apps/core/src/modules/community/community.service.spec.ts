// See identity.service.spec.ts's top-of-file comment for why these
// module paths are mocked rather than imported for real.
jest.mock("../../common/prisma.service", () => ({ PrismaService: class {} }));
jest.mock("../../common/audit-log.service", () => ({ AuditLogService: class {} }));

import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { AuditLogService } from "../../common/audit-log.service";
import { PrismaService } from "../../common/prisma.service";
import { CommunityService } from "./community.service";

describe("CommunityService — moderation", () => {
  let prisma: any;
  let auditLog: { record: jest.Mock };
  let service: CommunityService;

  beforeEach(() => {
    prisma = new PrismaService();
    prisma.communityProfile = { findUnique: jest.fn(), findMany: jest.fn(), upsert: jest.fn(), update: jest.fn() };
    prisma.communityReport = { create: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() };
    prisma.dailySummary = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.$transaction = jest.fn().mockImplementation(async (fn: any) => fn(prisma));

    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    service = new CommunityService(prisma, auditLog as unknown as AuditLogService);
  });

  describe("reportUser", () => {
    it("rejects reporting yourself", async () => {
      await expect(service.reportUser("user-1", { reportedUserId: "user-1", reason: "self report attempt" })).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.communityReport.create).not.toHaveBeenCalled();
    });

    it("rejects reporting a user with no community profile", async () => {
      prisma.communityProfile.findUnique.mockResolvedValue(null);
      await expect(
        service.reportUser("user-1", { reportedUserId: "user-2", reason: "abusive handle reported" }),
      ).rejects.toThrow(NotFoundException);
    });

    it("creates a report row for a valid target", async () => {
      prisma.communityProfile.findUnique.mockResolvedValue({ userId: "user-2", handle: "some_handle" });
      await service.reportUser("user-1", { reportedUserId: "user-2", reason: "abusive handle reported" });

      expect(prisma.communityReport.create).toHaveBeenCalledWith({
        data: { reporterUserId: "user-1", reportedUserId: "user-2", reason: "abusive handle reported" },
      });
    });
  });

  describe("listReports", () => {
    it("filters by status when given", async () => {
      prisma.communityReport.findMany.mockResolvedValue([]);
      await service.listReports("PENDING");
      expect(prisma.communityReport.findMany).toHaveBeenCalledWith({
        where: { status: "PENDING" },
        orderBy: { createdAt: "desc" },
      });
    });

    it("lists everything when no status given", async () => {
      prisma.communityReport.findMany.mockResolvedValue([]);
      await service.listReports();
      expect(prisma.communityReport.findMany).toHaveBeenCalledWith({
        where: undefined,
        orderBy: { createdAt: "desc" },
      });
    });
  });

  describe("resolveReportAsBan", () => {
    it("rejects an unknown report", async () => {
      prisma.communityReport.findUnique.mockResolvedValue(null);
      await expect(service.resolveReportAsBan("admin-1", "report-1", "abusive handle")).rejects.toThrow(
        NotFoundException,
      );
    });

    it("rejects a report that's already been resolved", async () => {
      prisma.communityReport.findUnique.mockResolvedValue({
        id: "report-1",
        status: "DISMISSED",
        reportedUserId: "user-2",
      });
      await expect(service.resolveReportAsBan("admin-1", "report-1", "abusive handle")).rejects.toThrow(
        ConflictException,
      );
    });

    it("bans the REPORTED user's profile and marks the report ACTIONED, audit-logged, all in one transaction", async () => {
      prisma.communityReport.findUnique.mockResolvedValue({
        id: "report-1",
        status: "PENDING",
        reporterUserId: "user-1",
        reportedUserId: "user-2",
      });

      await service.resolveReportAsBan("admin-1", "report-1", "impersonating another trader");

      expect(prisma.communityProfile.update).toHaveBeenCalledWith({
        where: { userId: "user-2" },
        data: { banned: true, bannedReason: "impersonating another trader" },
      });
      expect(prisma.communityReport.update).toHaveBeenCalledWith({
        where: { id: "report-1" },
        data: expect.objectContaining({ status: "ACTIONED", resolvedByUserId: "admin-1" }),
      });
      expect(auditLog.record).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "admin-1", action: "community_report.actioned_ban" }),
        expect.anything(),
      );
    });
  });

  describe("dismissReport", () => {
    it("rejects an unknown report", async () => {
      prisma.communityReport.findUnique.mockResolvedValue(null);
      await expect(service.dismissReport("admin-1", "report-1")).rejects.toThrow(NotFoundException);
    });

    it("marks the report DISMISSED without touching the reported profile at all", async () => {
      prisma.communityReport.findUnique.mockResolvedValue({
        id: "report-1",
        status: "PENDING",
        reportedUserId: "user-2",
      });

      await service.dismissReport("admin-1", "report-1");

      expect(prisma.communityProfile.update).not.toHaveBeenCalled();
      expect(prisma.communityReport.update).toHaveBeenCalledWith({
        where: { id: "report-1" },
        data: expect.objectContaining({ status: "DISMISSED", resolvedByUserId: "admin-1" }),
      });
    });
  });

  describe("getLeaderboard", () => {
    it("only queries opted-in AND not-banned profiles — banned is filtered at the source query, not after the fact", async () => {
      prisma.communityProfile.findMany.mockResolvedValue([]);
      await service.getLeaderboard();

      expect(prisma.communityProfile.findMany).toHaveBeenCalledWith({
        where: { optedIn: true, banned: false },
      });
    });
  });

  describe("upsertProfile", () => {
    it("never sets banned/bannedReason — a banned user can't lift their own ban by re-submitting their profile", async () => {
      prisma.communityProfile.findUnique.mockResolvedValue(null);
      prisma.communityProfile.upsert.mockResolvedValue({});

      await service.upsertProfile("user-1", { handle: "new_handle", optedIn: true });

      const call = prisma.communityProfile.upsert.mock.calls[0][0];
      expect(call.create).not.toHaveProperty("banned");
      expect(call.update).not.toHaveProperty("banned");
    });
  });
});
