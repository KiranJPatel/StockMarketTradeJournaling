import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Request } from "express";
import { authenticator } from "otplib";
import { AuthenticatedUser } from "../../common/decorators/current-user.decorator";
import { PrismaService } from "../../common/prisma.service";

const STEP_UP_HEADER = "X-Totp-Step-Up";

interface AuthedRequest extends Request {
  user: AuthenticatedUser;
}

/**
 * Step-up auth (architecture doc §22: "TOTP 2FA required as step-up auth
 * before broker connection ... specifically"). Distinct from
 * JwtAuthGuard: having a valid session JWT proves who you are *at login
 * time*; this guard proves it again, right now, for one specific
 * high-stakes action — connecting a broker account that will hold live
 * trading credentials. A stolen/replayed session token alone can't pass
 * this guard without also having the user's live TOTP device.
 *
 * Applied AFTER JwtAuthGuard (so `request.user` is already populated) via
 * `@UseGuards(JwtAuthGuard, TotpStepUpGuard)`.
 */
@Injectable()
export class TotpStepUpGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const stepUpCode = request.header(STEP_UP_HEADER);

    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: request.user.userId } });

    if (!user.totpEnabled || !user.totpSecret) {
      throw new ForbiddenException(
        "Two-factor authentication must be enabled before connecting a broker account.",
      );
    }

    if (!stepUpCode) {
      throw new UnauthorizedException(
        `A fresh 2FA code is required for this action (send it as the ${STEP_UP_HEADER} header).`,
      );
    }

    if (!authenticator.check(stepUpCode, user.totpSecret)) {
      throw new UnauthorizedException("Invalid 2FA code.");
    }

    return true;
  }
}
