// PrismaService's own module imports the generated Prisma client
// (`../../generated/prisma-client`), which doesn't exist until `prisma
// generate` has been run — not available in every environment this
// suite runs in. Mocking the module path (rather than mocking
// PrismaService's methods after importing the real class) means the
// real prisma.service.ts source, and therefore its problematic import,
// is never evaluated at all. See RedisRateLimitGuard's spec for the
// contrasting case: it depends only on RedisService (no Prisma), so it
// runs against a real Redis instead of a mock.
const mockFindUnique = jest.fn();
jest.mock("../prisma.service", () => ({
  PrismaService: class {
    user = { findUnique: mockFindUnique };
  },
}));

import { Controller, Get, INestApplication, UseGuards } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { Roles } from "../decorators/roles.decorator";
import { RolesGuard } from "./roles.guard";
import { PrismaService } from "../prisma.service";

/** Stands in for JwtAuthGuard — always "authenticates" as whatever
 * userId the test set on the class, and populates `request.user` the
 * same shape the real guard would. RolesGuard runs strictly after
 * JwtAuthGuard in production (see roles.decorator.ts's doc comment), so
 * this fake reproduces exactly the contract RolesGuard depends on
 * (`request.user.userId` already populated) without needing a real JWT. */
class FakeJwtAuthGuard {
  static currentUserId = "user-1";
  canActivate(context: import("@nestjs/common").ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    request.user = { userId: FakeJwtAuthGuard.currentUserId, email: "test@example.com" };
    return true;
  }
}

@Controller("test-admin")
class FakeAdminController {
  @Get("open")
  @UseGuards(FakeJwtAuthGuard)
  open() {
    return { ok: true };
  }

  @Get("admin-only")
  @UseGuards(FakeJwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  adminOnly() {
    return { ok: true };
  }

  @Get("admin-or-support")
  @UseGuards(FakeJwtAuthGuard, RolesGuard)
  @Roles("ADMIN", "SUPPORT")
  adminOrSupport() {
    return { ok: true };
  }
}

describe("RolesGuard (HTTP-level)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [FakeAdminController],
      providers: [RolesGuard, Reflector, PrismaService],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    mockFindUnique.mockReset();
  });

  it("does not query the DB at all for a route with no @Roles decorator", async () => {
    await request(app.getHttpServer()).get("/test-admin/open").expect(200);
    expect(mockFindUnique).not.toHaveBeenCalled();
  });

  it("allows an ADMIN through an @Roles(\"ADMIN\") route", async () => {
    mockFindUnique.mockResolvedValueOnce({ role: "ADMIN" });
    await request(app.getHttpServer()).get("/test-admin/admin-only").expect(200, { ok: true });
  });

  it("rejects a plain USER from an @Roles(\"ADMIN\") route with 403, not 401", async () => {
    mockFindUnique.mockResolvedValueOnce({ role: "USER" });
    const response = await request(app.getHttpServer()).get("/test-admin/admin-only").expect(403);
    expect(response.body.title ?? response.body.message).toBeDefined();
  });

  it("rejects when the user row can't be found (e.g. deleted mid-session)", async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    await request(app.getHttpServer()).get("/test-admin/admin-only").expect(403);
  });

  it("checks the role freshly from the DB on every request rather than caching — a promotion takes effect immediately", async () => {
    mockFindUnique.mockResolvedValueOnce({ role: "USER" });
    await request(app.getHttpServer()).get("/test-admin/admin-only").expect(403);

    mockFindUnique.mockResolvedValueOnce({ role: "ADMIN" });
    await request(app.getHttpServer()).get("/test-admin/admin-only").expect(200);

    expect(mockFindUnique).toHaveBeenCalledTimes(2);
  });

  it("allows SUPPORT through a route that accepts either ADMIN or SUPPORT", async () => {
    mockFindUnique.mockResolvedValueOnce({ role: "SUPPORT" });
    await request(app.getHttpServer()).get("/test-admin/admin-or-support").expect(200, { ok: true });
  });

  it("rejects USER from a route that accepts either ADMIN or SUPPORT", async () => {
    mockFindUnique.mockResolvedValueOnce({ role: "USER" });
    await request(app.getHttpServer()).get("/test-admin/admin-or-support").expect(403);
  });
});
