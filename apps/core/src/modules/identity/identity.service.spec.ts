// See roles.guard.spec.ts's top-of-file comment for why these module
// paths are mocked rather than imported for real: PrismaService's own
// source imports the generated Prisma client, which isn't present until
// `prisma generate` has run. AuditLogService is mocked for the same
// reason one level removed (it imports `Prisma.JsonNull` as a runtime
// value, not just a type, from the same generated client).
jest.mock("../../common/prisma.service", () => ({ PrismaService: class {} }));
jest.mock("../../common/audit-log.service", () => ({ AuditLogService: class {} }));

import { ConflictException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import * as argon2 from "argon2";
import { authenticator } from "otplib";
import { IdentityService } from "./identity.service";
import { AuditLogService } from "../../common/audit-log.service";
import { PrismaService } from "../../common/prisma.service";

/**
 * A deliberately narrow config: just the keys IdentityService actually
 * reads. `getOrThrow` genuinely throws for anything not in the map (not
 * just returning undefined) — matching NestJS's own ConfigService
 * contract, so a test that forgets to stub a required key fails loudly
 * with a clear message rather than silently signing tokens with
 * `"undefined"` as the secret.
 *
 * SMTP_* keys are deliberately absent — `get("SMTP_HOST")` returns
 * undefined, so `buildEmailChannel` (called once in IdentityService's
 * constructor) returns null and every email-sending code path in these
 * tests is a no-op, never attempting a real network call. See
 * `identity.service.ts`'s `emailChannel` field doc comment.
 */
function makeFakeConfig(overrides: Record<string, string> = {}): ConfigService {
  const values: Record<string, string> = {
    JWT_ACCESS_SECRET: "test-access-secret",
    JWT_REFRESH_SECRET: "test-refresh-secret",
    ...overrides,
  };
  return {
    get: (key: string, fallback?: unknown) => values[key] ?? fallback,
    getOrThrow: (key: string) => {
      if (values[key] === undefined) throw new Error(`Missing required config: ${key}`);
      return values[key];
    },
  } as unknown as ConfigService;
}

interface FakeUserRow {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  role: string;
  totpSecret: string | null;
  totpEnabled: boolean;
  recoveryCodeHashes: string[];
  tokenVersion: number;
  emailVerified: boolean;
  emailVerificationTokenHash: string | null;
  emailVerificationExpiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function makeUser(overrides: Partial<FakeUserRow> = {}): FakeUserRow {
  return {
    id: "user-1",
    email: "trader@example.com",
    passwordHash: "will-be-overwritten-in-most-tests",
    displayName: "Test Trader",
    role: "USER",
    totpSecret: null,
    totpEnabled: false,
    recoveryCodeHashes: [],
    tokenVersion: 0,
    emailVerified: false,
    emailVerificationTokenHash: null,
    emailVerificationExpiresAt: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

/** Every deleteMany/delete call `deleteAccount`'s transaction makes,
 * collected in call order so tests can assert the FK-safe ordering
 * without re-deriving it from schema.prisma every time — see this
 * repo's build notes for where that ordering was verified against a
 * real Postgres instance. */
function makeFakeTx(callOrder: string[]) {
  const tableNames = [
    "journalEntry",
    "corporateActionAdjustment",
    "strategyLeg",
    "contractNoteEntry",
    "strategy",
    "trade",
    "syncRun",
    "brokerConnection",
    "dailySummary",
    "taxReport",
    "taxLossCarryforward",
    "communityProfile",
    "communityReport",
    "notificationPreference",
    "pushSubscription",
    "notificationLog",
  ];
  const tx: Record<string, unknown> = {};
  for (const table of tableNames) {
    tx[table] = {
      deleteMany: jest.fn().mockImplementation(async () => {
        callOrder.push(`${table}.deleteMany`);
        return { count: 0 };
      }),
    };
  }
  tx.user = {
    delete: jest.fn().mockImplementation(async () => {
      callOrder.push("user.delete");
      return makeUser();
    }),
  };
  return tx;
}

describe("IdentityService", () => {
  let prisma: any;
  let auditLog: { record: jest.Mock };
  let jwt: JwtService;
  let config: ConfigService;
  let service: IdentityService;

  beforeEach(() => {
    prisma = new PrismaService();
    prisma.user = {
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    };
    prisma.$transaction = jest.fn();

    auditLog = { record: jest.fn().mockResolvedValue(undefined) };
    jwt = new JwtService({});
    config = makeFakeConfig();
    service = new IdentityService(prisma, jwt, config, auditLog as unknown as AuditLogService);
  });

  describe("signup", () => {
    it("hashes the password with argon2 rather than storing it in any recoverable form", async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      let capturedHash = "";
      prisma.user.create.mockImplementation(async ({ data }: any) => {
        capturedHash = data.passwordHash;
        return makeUser({ email: data.email, displayName: data.displayName, passwordHash: capturedHash });
      });
      prisma.user.update.mockResolvedValue(makeUser());

      await service.signup({ email: "new@example.com", password: "correct horse battery", displayName: "New" });

      expect(capturedHash).not.toBe("correct horse battery");
      expect(capturedHash.startsWith("$argon2")).toBe(true);
      await expect(argon2.verify(capturedHash, "correct horse battery")).resolves.toBe(true);
    });

    it("rejects signup for an email that already exists", async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser());

      await expect(
        service.signup({ email: "trader@example.com", password: "whatever12345", displayName: "X" }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it("generates and stores an email-verification token hash, never the plaintext token", async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(makeUser());
      let verificationUpdateData: any;
      prisma.user.update.mockImplementation(async ({ data }: any) => {
        verificationUpdateData = data;
        return makeUser();
      });

      await service.signup({ email: "trader@example.com", password: "whatever12345", displayName: "X" });

      expect(verificationUpdateData.emailVerificationTokenHash).toBeDefined();
      expect(verificationUpdateData.emailVerificationTokenHash).toHaveLength(64); // sha256 hex
      expect(verificationUpdateData.emailVerificationExpiresAt).toBeInstanceOf(Date);
    });

    it("returns the public user shape including role and emailVerified, never passwordHash", async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(makeUser({ role: "USER", emailVerified: false }));
      prisma.user.update.mockResolvedValue(makeUser());

      const { user } = await service.signup({
        email: "trader@example.com",
        password: "whatever12345",
        displayName: "Test Trader",
      });

      expect(user).toEqual({
        id: "user-1",
        email: "trader@example.com",
        displayName: "Test Trader",
        role: "USER",
        twoFactorEnabled: false,
        emailVerified: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      expect((user as any).passwordHash).toBeUndefined();
    });
  });

  describe("login", () => {
    it("succeeds with the correct password and returns a token pair", async () => {
      const passwordHash = await argon2.hash("correct-password-123");
      prisma.user.findUnique.mockResolvedValue(makeUser({ passwordHash }));

      const { tokens } = await service.login({ email: "trader@example.com", password: "correct-password-123" });

      expect(tokens.accessToken).toEqual(expect.any(String));
      expect(tokens.refreshToken).toEqual(expect.any(String));
    });

    it("rejects an incorrect password", async () => {
      const passwordHash = await argon2.hash("correct-password-123");
      prisma.user.findUnique.mockResolvedValue(makeUser({ passwordHash }));

      await expect(
        service.login({ email: "trader@example.com", password: "wrong-password" }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it("rejects an unknown email with the SAME exception as a wrong password — no account-existence leak", async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.login({ email: "nobody@example.com", password: "whatever12345" }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it("requires a TOTP code once 2FA is enabled", async () => {
      const passwordHash = await argon2.hash("correct-password-123");
      prisma.user.findUnique.mockResolvedValue(
        makeUser({ passwordHash, totpEnabled: true, totpSecret: authenticator.generateSecret() }),
      );

      await expect(
        service.login({ email: "trader@example.com", password: "correct-password-123" }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it("rejects an incorrect TOTP code", async () => {
      const passwordHash = await argon2.hash("correct-password-123");
      prisma.user.findUnique.mockResolvedValue(
        makeUser({ passwordHash, totpEnabled: true, totpSecret: authenticator.generateSecret() }),
      );

      await expect(
        service.login({ email: "trader@example.com", password: "correct-password-123", totpCode: "000000" }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it("succeeds with a valid TOTP code", async () => {
      const passwordHash = await argon2.hash("correct-password-123");
      const totpSecret = authenticator.generateSecret();
      prisma.user.findUnique.mockResolvedValue(makeUser({ passwordHash, totpEnabled: true, totpSecret }));

      const { tokens } = await service.login({
        email: "trader@example.com",
        password: "correct-password-123",
        totpCode: authenticator.generate(totpSecret),
      });

      expect(tokens.accessToken).toEqual(expect.any(String));
    });
  });

  describe("refresh — tokenVersion revocation", () => {
    it("issues a new token pair for a refresh token whose tv still matches the user's current tokenVersion", async () => {
      const refreshToken = await jwt.signAsync(
        { sub: "user-1", email: "trader@example.com", tv: 0 },
        { secret: "test-refresh-secret" },
      );
      prisma.user.findUnique.mockResolvedValue(makeUser({ tokenVersion: 0 }));

      const tokens = await service.refresh(refreshToken);

      expect(tokens.accessToken).toEqual(expect.any(String));
    });

    it("rejects a refresh token whose tv is stale — the exact mechanism behind 'sign out everywhere'", async () => {
      // Token was minted when tokenVersion was 0 ...
      const refreshToken = await jwt.signAsync(
        { sub: "user-1", email: "trader@example.com", tv: 0 },
        { secret: "test-refresh-secret" },
      );
      // ... but logoutAllDevices has since bumped it to 1.
      prisma.user.findUnique.mockResolvedValue(makeUser({ tokenVersion: 1 }));

      await expect(service.refresh(refreshToken)).rejects.toThrow(UnauthorizedException);
    });

    it("rejects a garbage/invalid-signature refresh token", async () => {
      await expect(service.refresh("not-a-real-jwt")).rejects.toThrow(UnauthorizedException);
    });

    it("rejects a refresh token signed with the WRONG secret (e.g. an access token presented as a refresh token)", async () => {
      const wrongSecretToken = await jwt.signAsync(
        { sub: "user-1", email: "trader@example.com", tv: 0 },
        { secret: "some-other-secret" },
      );
      await expect(service.refresh(wrongSecretToken)).rejects.toThrow(UnauthorizedException);
    });

    it("rejects when the user no longer exists", async () => {
      const refreshToken = await jwt.signAsync(
        { sub: "deleted-user", email: "gone@example.com", tv: 0 },
        { secret: "test-refresh-secret" },
      );
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.refresh(refreshToken)).rejects.toThrow(UnauthorizedException);
    });
  });

  describe("logoutAllDevices", () => {
    it("increments tokenVersion and re-issues tokens carrying the NEW version", async () => {
      prisma.user.update.mockResolvedValue(makeUser({ tokenVersion: 1 }));

      const tokens = await service.logoutAllDevices("user-1");

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: "user-1" },
        data: { tokenVersion: { increment: 1 } },
      });

      const decoded = await jwt.verifyAsync<{ tv: number }>(tokens.refreshToken, {
        secret: "test-refresh-secret",
      });
      expect(decoded.tv).toBe(1);
    });

    it("a refresh token issued by logoutAllDevices passes refresh()'s own tv check", async () => {
      prisma.user.update.mockResolvedValue(makeUser({ tokenVersion: 1 }));
      const { refreshToken } = await service.logoutAllDevices("user-1");

      prisma.user.findUnique.mockResolvedValue(makeUser({ tokenVersion: 1 }));
      await expect(service.refresh(refreshToken)).resolves.toMatchObject({ accessToken: expect.any(String) });
    });
  });

  describe("verifyEmail", () => {
    it("marks the account verified and clears the token fields for a valid, unexpired token", async () => {
      // We don't know the exact plaintext token IdentityService's own
      // hashVerificationToken would produce for an arbitrary string —
      // sendVerificationEmail generates it internally — so exercise the
      // real signup path first to get a genuine token/hash pair, the
      // same way `POST /auth/verify-email` would actually be reached in
      // production (a link mailed to the user, not test-constructed).
      let plaintextTokenSentToEmailChannel: string | undefined;
      const configWithSmtp = makeFakeConfig({ SMTP_HOST: "smtp.test", SMTP_USER: "u", SMTP_PASS: "p" });
      const svc = new IdentityService(prisma, jwt, configWithSmtp, auditLog as unknown as AuditLogService);
      // The constructed EmailChannel would try a real SMTP connection on
      // send() — swap it for a spy after construction rather than
      // configuring real SMTP.
      (svc as any).emailChannel = {
        send: jest.fn().mockImplementation(async (_to: string, payload: { body: string }) => {
          const match = /token=([a-f0-9]+)/.exec(payload.body);
          plaintextTokenSentToEmailChannel = match?.[1];
        }),
      };

      let storedHash = "";
      let storedExpiry: Date | undefined;
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue(makeUser());
      prisma.user.update.mockImplementation(async ({ data }: any) => {
        storedHash = data.emailVerificationTokenHash;
        storedExpiry = data.emailVerificationExpiresAt;
        return makeUser({ emailVerificationTokenHash: storedHash, emailVerificationExpiresAt: storedExpiry });
      });

      await svc.signup({ email: "trader@example.com", password: "whatever12345", displayName: "X" });
      expect(plaintextTokenSentToEmailChannel).toBeDefined();

      prisma.user.findUnique.mockResolvedValue(
        makeUser({
          emailVerificationTokenHash: storedHash,
          emailVerificationExpiresAt: storedExpiry,
          emailVerified: false,
        }),
      );
      prisma.user.update.mockResolvedValue(makeUser({ emailVerified: true }));

      await svc.verifyEmail(plaintextTokenSentToEmailChannel!);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: "user-1" },
        data: { emailVerified: true, emailVerificationTokenHash: null, emailVerificationExpiresAt: null },
      });
    });

    it("rejects an unknown token", async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.verifyEmail("bogus-token")).rejects.toThrow(NotFoundException);
    });

    it("rejects an expired token", async () => {
      prisma.user.findUnique.mockResolvedValue(
        makeUser({
          emailVerificationTokenHash: "somehash",
          emailVerificationExpiresAt: new Date(Date.now() - 1000), // already expired
        }),
      );
      await expect(service.verifyEmail("some-token")).rejects.toThrow(UnauthorizedException);
    });
  });

  describe("resendVerificationEmail", () => {
    it("is a no-op for an already-verified account", async () => {
      prisma.user.findUniqueOrThrow.mockResolvedValue(makeUser({ emailVerified: true }));

      await service.resendVerificationEmail("user-1");

      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it("generates a fresh token for an unverified account", async () => {
      prisma.user.findUniqueOrThrow.mockResolvedValue(makeUser({ emailVerified: false }));
      prisma.user.update.mockResolvedValue(makeUser());

      await service.resendVerificationEmail("user-1");

      expect(prisma.user.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "user-1" },
          data: expect.objectContaining({
            emailVerificationTokenHash: expect.any(String),
          }),
        }),
      );
    });
  });

  describe("deleteAccount — DPDP erasure", () => {
    it("rejects an incorrect password without touching any data", async () => {
      const passwordHash = await argon2.hash("real-password-123");
      prisma.user.findUnique.mockResolvedValue(makeUser({ passwordHash }));

      await expect(service.deleteAccount("user-1", "wrong-password")).rejects.toThrow(UnauthorizedException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("rejects when the user doesn't exist", async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.deleteAccount("nonexistent", "whatever")).rejects.toThrow(UnauthorizedException);
    });

    it("deletes every dependent table before the user row, and audit-logs before any deletion", async () => {
      const passwordHash = await argon2.hash("real-password-123");
      prisma.user.findUnique.mockResolvedValue(makeUser({ passwordHash }));

      const callOrder: string[] = [];
      const fakeTx = makeFakeTx(callOrder);
      // auditLog.record is called with `tx` as its second argument in
      // deleteAccount — route it through the same callOrder array so
      // "audit log first" is verifiable against the same timeline as
      // every deleteMany call, not asserted separately/disconnectedly.
      auditLog.record.mockImplementation(async () => {
        callOrder.push("auditLog.record");
      });
      prisma.$transaction.mockImplementation(async (fn: any) => fn(fakeTx));

      await service.deleteAccount("user-1", "real-password-123");

      expect(callOrder[0]).toBe("auditLog.record");
      expect(callOrder[callOrder.length - 1]).toBe("user.delete");

      // Every table with a composite FK into `trades` (see
      // schema.prisma's "references trades' partitioned PK" comments)
      // must be cleared before `trade.deleteMany` itself.
      const tradeIndex = callOrder.indexOf("trade.deleteMany");
      for (const dependent of [
        "journalEntry.deleteMany",
        "corporateActionAdjustment.deleteMany",
        "strategyLeg.deleteMany",
        "contractNoteEntry.deleteMany",
      ]) {
        expect(callOrder.indexOf(dependent)).toBeLessThan(tradeIndex);
      }

      // syncRun (references brokerConnection, not nullable) before
      // brokerConnection itself.
      expect(callOrder.indexOf("syncRun.deleteMany")).toBeLessThan(callOrder.indexOf("brokerConnection.deleteMany"));

      // strategyLeg (references strategy) before strategy.
      expect(callOrder.indexOf("strategyLeg.deleteMany")).toBeLessThan(callOrder.indexOf("strategy.deleteMany"));

      // trade (references brokerConnection, nullable) before
      // brokerConnection.
      expect(tradeIndex).toBeLessThan(callOrder.indexOf("brokerConnection.deleteMany"));
    });

    it("passes a 30-second transaction timeout — the default ~5s is too tight for a full account's worth of tables", async () => {
      const passwordHash = await argon2.hash("real-password-123");
      prisma.user.findUnique.mockResolvedValue(makeUser({ passwordHash }));
      prisma.$transaction.mockImplementation(async (fn: any) => fn(makeFakeTx([])));

      await service.deleteAccount("user-1", "real-password-123");

      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 30_000 });
    });
  });
});
