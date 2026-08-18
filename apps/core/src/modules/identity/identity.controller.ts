import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Request, Response } from "express";
import { AuthTokens, User } from "@stock-journal/shared";
import { CurrentUser, AuthenticatedUser } from "../../common/decorators/current-user.decorator";
import { RateLimit } from "../../common/decorators/rate-limit.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RedisRateLimitGuard } from "../../common/guards/redis-rate-limit.guard";
import { PrismaService } from "../../common/prisma.service";
import { ttlToMs } from "../../common/ttl";
import { LoginDto, SignupDto, VerifyEmailDto, VerifyTotpDto, DeleteAccountDto } from "./dto/identity.dto";
import { IdentityService, IssuedTokens } from "./identity.service";

const REFRESH_COOKIE_NAME = "refresh_token";

@Controller("auth")
export class IdentityController {
  constructor(
    private readonly identity: IdentityService,
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  @Post("signup")
  @UseGuards(RedisRateLimitGuard)
  @RateLimit({ name: "auth.signup", capacity: 5, refillPerSecond: 5 / 3600 })
  async signup(@Body() dto: SignupDto, @Res({ passthrough: true }) res: Response) {
    const { user, tokens } = await this.identity.signup(dto);
    this.setRefreshCookie(res, tokens);
    return { user, tokens: this.toPublicTokens(tokens) };
  }

  /** Rate limited per IP (there's no authenticated user yet at this
   * point — see RedisRateLimitGuard's identity-resolution comment) —
   * this is specifically what the per-endpoint Redis token bucket exists
   * for (architecture doc §22 Security Model), on top of and tighter
   * than the app-wide ThrottlerModule safety net. */
  @Post("login")
  @HttpCode(HttpStatus.OK)
  @UseGuards(RedisRateLimitGuard)
  @RateLimit({ name: "auth.login", capacity: 10, refillPerSecond: 10 / 60 })
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const { user, tokens } = await this.identity.login(dto);
    this.setRefreshCookie(res, tokens);
    return { user, tokens: this.toPublicTokens(tokens) };
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const refreshToken = req.cookies?.[REFRESH_COOKIE_NAME] as string | undefined;
    if (!refreshToken) {
      throw new UnauthorizedException("No refresh token provided.");
    }
    const tokens = await this.identity.refresh(refreshToken);
    this.setRefreshCookie(res, tokens);
    return { tokens: this.toPublicTokens(tokens) };
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  logout(@Res({ passthrough: true }) res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, { path: "/auth" });
  }

  /** "Sign out everywhere" — see IdentityService.logoutAllDevices' doc
   * comment. Re-sets the refresh cookie with a freshly issued pair
   * (carrying the bumped tokenVersion) so the calling device stays
   * logged in; every other device's refresh token stops working on its
   * next use. */
  @Post("logout-all")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async logoutAllDevices(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const tokens = await this.identity.logoutAllDevices(user.userId);
    this.setRefreshCookie(res, tokens);
    return { tokens: this.toPublicTokens(tokens) };
  }

  @Get("me")
  @UseGuards(JwtAuthGuard)
  async me(@CurrentUser() user: AuthenticatedUser): Promise<User> {
    const record = await this.prisma.user.findUniqueOrThrow({ where: { id: user.userId } });
    return {
      id: record.id,
      email: record.email,
      displayName: record.displayName,
      role: record.role,
      twoFactorEnabled: record.totpEnabled,
      emailVerified: record.emailVerified,
      createdAt: record.createdAt.toISOString(),
    };
  }

  @Post("totp/setup")
  @UseGuards(JwtAuthGuard)
  setupTotp(@CurrentUser() user: AuthenticatedUser) {
    return this.identity.setupTotp(user.userId);
  }

  @Post("totp/verify")
  @UseGuards(JwtAuthGuard)
  verifyTotp(@CurrentUser() user: AuthenticatedUser, @Body() dto: VerifyTotpDto) {
    return this.identity.verifyTotp(user.userId, dto.totpCode);
  }

  @Post("verify-email")
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(RedisRateLimitGuard)
  @RateLimit({ name: "auth.verify-email", capacity: 10, refillPerSecond: 10 / 60 })
  async verifyEmail(@Body() dto: VerifyEmailDto): Promise<void> {
    await this.identity.verifyEmail(dto.token);
  }

  @Post("resend-verification")
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, RedisRateLimitGuard)
  @RateLimit({ name: "auth.resend-verification", capacity: 3, refillPerSecond: 3 / 600 })
  async resendVerification(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.identity.resendVerificationEmail(user.userId);
  }

  /** DPDP Act 2023 "right to erasure" — see IdentityService.deleteAccount's
   * doc comment for exactly what this does and doesn't remove. Rate
   * limited on top of the password check itself, same reasoning as
   * login's rate limit — this endpoint IS a password-verification oracle. */
  @Delete("me")
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(JwtAuthGuard, RedisRateLimitGuard)
  @RateLimit({ name: "auth.delete-account", capacity: 3, refillPerSecond: 3 / 600 })
  async deleteAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.identity.deleteAccount(user.userId, dto.password);
    res.clearCookie(REFRESH_COOKIE_NAME, { path: "/auth" });
  }

  private setRefreshCookie(res: Response, tokens: IssuedTokens): void {
    res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
      httpOnly: true,
      secure: this.config.get("NODE_ENV") === "production",
      sameSite: "lax",
      path: "/auth",
      maxAge: ttlToMs(this.config.get<string>("JWT_REFRESH_TTL", "30d")),
    });
  }

  private toPublicTokens(tokens: IssuedTokens): AuthTokens {
    return {
      accessToken: tokens.accessToken,
      refreshTokenIssued: true,
      expiresAt: tokens.expiresAt.toISOString(),
    };
  }
}
