import { SetMetadata } from "@nestjs/common";
import { Role } from "../../../generated/prisma-client";

export const ROLES_KEY = "roles";

/** Marks a controller method as requiring one of the given roles — read
 * by RolesGuard. Always pair with `@UseGuards(JwtAuthGuard, RolesGuard)`
 * (in that order — RolesGuard needs `request.user` already populated).
 * Usage: `@Roles("ADMIN")`. */
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
