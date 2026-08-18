import { createHash, randomBytes } from "node:crypto";
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import * as argon2 from "argon2";
import { authenticator } from "otplib";
import * as QRCode from "qrcode";
import { AuditLogService } from "../../common/audit-log.service";
import { PrismaService } from "../../common/prisma.service";
import { ttlToMs } from "../../common/ttl";
import { buildEmailChannel } from "../notifications/channels/channel-factory";
import { generateRecoveryCodes } from "./business-logic/recovery-codes";
import { LoginDto, SignupDto } from "./dto/identity.dto";

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
}

const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000; // 24h

@Injectable()
export class IdentityService {
  private readonly logger = new Logger(IdentityService.name);
  /** Built once, not per-signup — same reuse pattern
   * NotificationDispatcherService uses (see channel-factory.ts's doc
   * comment). Null when SMTP isn't configured, in which case signup
   * still succeeds — email verification becomes unreachable (no email
   * ever arrives) but doesn't block account creation itself; see
   * `sendVerificationEmail`.
   *
   * Assigned in the constructor BODY, not as a field initializer —
   * this class targets ES2022 (useDefineForClassFields defaults true),
   * under which field initializers run before constructor-parameter
   * properties are assigned; a field initializer here referencing
   * `this.config` would see it as undefined. */
  private readonly emailChannel: ReturnType<typeof buildEmailChannel>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly auditLog: AuditLogService,
  ) {
    this.emailChannel = buildEmailChannel(this.config);
  }

  async signup(dto: SignupDto) {
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) {
      throw new ConflictException("An account with this email already exists.");
    }

    const passwordHash = await argon2.hash(dto.password);
    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        passwordHash,
        displayName: dto.displayName,
      },
    });

    await this.sendVerificationEmail(user.id, user.email);

    const tokens = await this.issueTokens(user.id, user.email, user.tokenVersion);
    return { user: this.toPublicUser(user), tokens };
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    // Constant-shape response whether the email exists or not, to avoid
    // leaking account existence via timing/response differences.
    const passwordValid = user
      ? await argon2.verify(user.passwordHash, dto.password)
      : await argon2.hash(dto.password).then(() => false);

    if (!user || !passwordValid) {
      throw new UnauthorizedException("Invalid email or password.");
    }

    if (user.totpEnabled) {
      if (!dto.totpCode) {
        throw new UnauthorizedException("2FA code required.");
      }
      const isValidTotp =
        !!user.totpSecret && authenticator.check(dto.totpCode, user.totpSecret);
      if (!isValidTotp) {
        throw new UnauthorizedException("Invalid 2FA code.");
      }
    }

    const tokens = await this.issueTokens(user.id, user.email, user.tokenVersion);
    return { user: this.toPublicUser(user), tokens };
  }

  async refresh(refreshToken: string) {
    let payload: { sub: string; email: string; tv: number };
    try {
      payload = await this.jwt.verifyAsync(refreshToken, {
        secret: this.config.getOrThrow<string>("JWT_REFRESH_SECRET"),
      });
    } catch {
      throw new UnauthorizedException("Invalid or expired refresh token.");
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) {
      throw new UnauthorizedException();
    }

    // A refresh token minted before the user's most recent
    // logoutAllDevices call carries the OLD tokenVersion in its `tv`
    // claim — its signature and expiry are still perfectly valid, this
    // check is what actually revokes it. See User.tokenVersion's doc
    // comment in schema.prisma for why this is checked here and NOT in
    // JwtStrategy on every access-token-validated request.
    if (payload.tv !== user.tokenVersion) {
      throw new UnauthorizedException("This session has been signed out. Please log in again.");
    }

    return this.issueTokens(user.id, user.email, user.tokenVersion);
  }

  /** "Sign out everywhere" (architecture doc §22). Bumps tokenVersion so
   * every OTHER refresh token issued before this call stops working the
   * next time it's used — see `refresh`'s `tv` check. Immediately
   * re-issues a fresh token pair (carrying the new tokenVersion) for the
   * CALLING device so the person who asked for this isn't logged out of
   * their own current session; anywhere else they were logged in has to
   * log in again. */
  async logoutAllDevices(userId: string): Promise<IssuedTokens> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
    return this.issueTokens(user.id, user.email, user.tokenVersion);
  }

  /** Idempotent-ish from the caller's perspective: if the user is
   * already verified this is a no-op rather than an error, so a client
   * retrying a resend button click after a slow success doesn't need to
   * special-case "already verified" as a failure. */
  async resendVerificationEmail(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerified) return;
    await this.sendVerificationEmail(user.id, user.email);
  }

  async verifyEmail(token: string): Promise<void> {
    const tokenHash = hashVerificationToken(token);
    const user = await this.prisma.user.findUnique({
      where: { emailVerificationTokenHash: tokenHash },
    });
    if (!user) {
      throw new NotFoundException("Invalid or already-used verification link.");
    }
    if (!user.emailVerificationExpiresAt || user.emailVerificationExpiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException("This verification link has expired. Request a new one.");
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    });
  }

  /**
   * DPDP Act 2023 "data subject deletion" workflow — genuinely erases
   * the account and everything it owns, in one transaction, rather than
   * flipping a `deletedAt` flag while the row (and every table
   * referencing it) stays intact. Deletes children before parents in
   * dependency order so no foreign-key constraint is violated along the
   * way — see this method's own inline comments for which table
   * references which.
   *
   * Two things deliberately AREN'T touched:
   * - `AuditLog` rows referencing this user. There's no foreign key from
   *   audit_log to users at all (see that model's own doc comment —
   *   it's designed to survive exactly this) and the table is
   *   append-only by DB trigger. This is a real, standard tension in
   *   "right to erasure" regimes: DPDP is about erasing PERSONAL data
   *   (email, name, trade history, broker tokens — all deleted below),
   *   not about destroying a security/compliance audit trail. Once this
   *   method finishes, `audit_log.user_id` for this user is an orphaned
   *   UUID that can never be resolved back to an email or name again —
   *   pseudonymized, not identifying, which is the standard way this
   *   tension gets resolved in practice.
   * - `NotificationLog` rows ARE deleted (see below) despite being
   *   similarly "append-only-by-convention" — unlike audit_log it's
   *   explicitly documented as operational telemetry, not a compliance
   *   record (see that model's own doc comment), so there's no
   *   comparable reason to keep it around.
   *
   * `CorporateAction` and `TaxRuleset` rows are never touched — they're
   * market-wide/admin-managed data, not owned by any one user.
   */
  async deleteAccount(userId: string, password: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();

    const passwordValid = await argon2.verify(user.passwordHash, password);
    if (!passwordValid) {
      throw new UnauthorizedException("Incorrect password.");
    }

    await this.prisma.$transaction(
      async (tx) => {
        // One last audit row before the trail goes pseudonymous — see
        // this method's doc comment for why audit_log itself survives.
        await this.auditLog.record(
          { userId, action: "user.account_deleted", entityType: "User", entityId: userId },
          tx,
        );

        // Composite-FK-against-Trade tables first (journal entries,
        // corporate action adjustments, strategy legs, contract note
        // entries — see schema.prisma's "references trades' partitioned
        // PK" comments on each).
        await tx.journalEntry.deleteMany({ where: { userId } });
        await tx.corporateActionAdjustment.deleteMany({ where: { userId } });
        await tx.strategyLeg.deleteMany({ where: { userId } });
        await tx.contractNoteEntry.deleteMany({ where: { userId } });

        // Strategy (parent of strategyLeg, already emptied above).
        await tx.strategy.deleteMany({ where: { userId } });

        // Trade itself — must come after every table with a composite
        // FK into it (all four deleted above) and before
        // brokerConnection (trades hold a nullable FK to it).
        await tx.trade.deleteMany({ where: { userId } });

        // syncRun references brokerConnection (not nullable) — must be
        // emptied before brokerConnection itself.
        await tx.syncRun.deleteMany({ where: { userId } });
        await tx.brokerConnection.deleteMany({ where: { userId } });

        // No inter-dependencies among the rest.
        await tx.dailySummary.deleteMany({ where: { userId } });
        await tx.taxReport.deleteMany({ where: { userId } });
        // Has a real (RESTRICT, not SET NULL) FK to users — deleting
        // the user row before this would fail outright, not just leave
        // an orphan. Must come after taxReport (whose deletion would
        // otherwise SET NULL this table's sourceReportId FK, which is
        // harmless either way since these rows are about to go too) and
        // before user.delete below.
        await tx.taxLossCarryforward.deleteMany({ where: { userId } });
        await tx.communityProfile.deleteMany({ where: { userId } });
        // No FK to users (same reasoning as audit_log — see that
        // model's doc comment) but, unlike audit_log, genuinely
        // in-scope for DPDP erasure: a moderation report has no
        // comparable "security audit trail" justification for surviving
        // the account it's about. Covers both directions — reports this
        // user FILED and reports FILED AGAINST them.
        await tx.communityReport.deleteMany({
          where: { OR: [{ reporterUserId: userId }, { reportedUserId: userId }] },
        });
        await tx.notificationPreference.deleteMany({ where: { userId } });
        await tx.pushSubscription.deleteMany({ where: { userId } });
        await tx.notificationLog.deleteMany({ where: { userId } });

        await tx.user.delete({ where: { id: userId } });
      },
      // A power user's full trade history is a lot of rows across a lot
      // of tables — the default ~5s Prisma interactive-transaction
      // timeout is too tight for that, this isn't a hot-path request.
      { timeout: 30_000 },
    );

    if (this.emailChannel) {
      try {
        await this.emailChannel.send(user.email, {
          title: "Your Stock Journal account has been deleted",
          body: "This confirms your account and all associated data have been permanently deleted, as requested.",
        });
      } catch (error) {
        // Best-effort — the deletion itself already succeeded and must
        // not be rolled back just because the confirmation email failed
        // to send.
        this.logger.warn(
          `Failed to send account-deletion confirmation to ${user.email}: ${(error as Error).message}`,
        );
      }
    }
  }

  async setupTotp(userId: string) {
    const secret = authenticator.generateSecret();
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });

    await this.prisma.user.update({
      where: { id: userId },
      data: { totpSecret: secret }, // totpEnabled flips true only after /totp/verify
    });

    const otpAuthUrl = authenticator.keyuri(user.email, "Stock Journal", secret);
    const qrCodeDataUrl = await QRCode.toDataURL(otpAuthUrl);

    return { secret, otpAuthUrl, qrCodeDataUrl };
  }

  async verifyTotp(userId: string, code: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.totpSecret || !authenticator.check(code, user.totpSecret)) {
      throw new UnauthorizedException("Invalid 2FA code.");
    }

    const recoveryCodes = generateRecoveryCodes();
    const recoveryCodeHashes = await Promise.all(
      recoveryCodes.map((code) => argon2.hash(code)),
    );

    await this.prisma.user.update({
      where: { id: userId },
      data: { totpEnabled: true, recoveryCodeHashes },
    });

    // Plaintext codes are returned exactly once and never stored.
    return { codes: recoveryCodes };
  }

  /** Best-effort: a signup/resend should not fail just because SMTP is
   * unreachable or unconfigured — the account still works for
   * everything except whatever a caller chooses to gate on
   * emailVerified (nothing does today; this lays the groundwork). */
  private async sendVerificationEmail(userId: string, email: string): Promise<void> {
    const token = randomBytes(32).toString("hex");
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        emailVerificationTokenHash: hashVerificationToken(token),
        emailVerificationExpiresAt: new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS),
      },
    });

    if (!this.emailChannel) return; // see this.emailChannel's doc comment

    const frontendOrigin = this.config.get<string>("CORS_ORIGIN", "http://localhost:3000");
    const verifyUrl = `${frontendOrigin}/verify-email?token=${encodeURIComponent(token)}`;

    try {
      await this.emailChannel.send(email, {
        title: "Verify your Stock Journal email",
        body: `Confirm your email address to finish setting up your account: ${verifyUrl}\n\nThis link expires in 24 hours.`,
      });
    } catch (error) {
      this.logger.warn(`Failed to send verification email to ${email}: ${(error as Error).message}`);
    }
  }

  private async issueTokens(userId: string, email: string, tokenVersion: number): Promise<IssuedTokens> {
    const accessTtl = this.config.get<string>("JWT_ACCESS_TTL", "15m");
    const refreshTtl = this.config.get<string>("JWT_REFRESH_TTL", "30d");

    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(
        { sub: userId, email },
        { secret: this.config.getOrThrow<string>("JWT_ACCESS_SECRET"), expiresIn: accessTtl },
      ),
      this.jwt.signAsync(
        { sub: userId, email, tv: tokenVersion },
        { secret: this.config.getOrThrow<string>("JWT_REFRESH_SECRET"), expiresIn: refreshTtl },
      ),
    ]);

    return { accessToken, refreshToken, expiresAt: new Date(Date.now() + ttlToMs(accessTtl)) };
  }

  private toPublicUser(user: {
    id: string;
    email: string;
    displayName: string;
    role: string;
    totpEnabled: boolean;
    emailVerified: boolean;
    createdAt: Date;
  }) {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      twoFactorEnabled: user.totpEnabled,
      emailVerified: user.emailVerified,
      createdAt: user.createdAt.toISOString(),
    };
  }
}

function hashVerificationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
