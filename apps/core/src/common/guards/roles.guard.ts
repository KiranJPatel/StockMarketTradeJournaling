import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Request } from "express";
import { PrismaService } from "../prisma.service";
import { AuthenticatedUser } from "../decorators/current-user.decorator";
import { ROLES_KEY } from "../decorators/roles.decorator";

interface AuthedRequest extends Request {
  user: AuthenticatedUser;
}

/**
 * RBAC (architecture doc §22: "roles — user, support, admin — enforced
 * via NestJS guards"). Applied after JwtAuthGuard so `request.user` is
 * already populated; looks the CURRENT role up from the database rather
 * than trusting a `role` claim baked into the access token, so a role
 * change (e.g. an admin demoted mid-session) takes effect on that
 * user's very next request rather than waiting for their token to
 * expire. This DB read only happens on the small number of endpoints
 * actually decorated with `@Roles(...)` — not on every authenticated
 * request — so it doesn't add the per-request cost that checking
 * tokenVersion this way on EVERY route would (see User.tokenVersion's
 * doc comment for why that one stays out of the access-token hot path).
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.get<string[] | undefined>(ROLES_KEY, context.getHandler());
    if (!requiredRoles || requiredRoles.length === 0) return true;

    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const user = await this.prisma.user.findUnique({
      where: { id: request.user.userId },
      select: { role: true },
    });

    if (!user || !requiredRoles.includes(user.role)) {
      throw new ForbiddenException("You do not have permission to perform this action.");
    }

    return true;
  }
}
