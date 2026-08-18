import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import { Request } from "express";

export interface AuthenticatedUser {
  userId: string;
  email: string;
}

interface RequestWithUser extends Request {
  user: AuthenticatedUser;
}

/** Pulls the authenticated user off the request, populated by JwtAuthGuard.
 * Use as a controller method param: `@CurrentUser() user: AuthenticatedUser`. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest<RequestWithUser>();
    return request.user;
  },
);
