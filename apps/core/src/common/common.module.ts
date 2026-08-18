import { Global, Module } from "@nestjs/common";
import { AuditLogService } from "./audit-log.service";
import { PrismaService } from "./prisma.service";
import { RedisService } from "./redis.service";

/**
 * `@Global()` — imported exactly ONCE, in AppModule, and every other
 * module in the app can then inject PrismaService/RedisService/
 * AuditLogService without listing them in its own `providers` array or
 * importing this module itself.
 *
 * Replaces a real, if easy-to-miss, production-readiness gap: before
 * this, nine feature modules each independently declared `PrismaService`
 * as their own provider (and seven did the same for `RedisService`),
 * which under Nest's default module-scoped DI means each one got its
 * OWN separate instance — its own `PrismaClient` with its own
 * connection pool, its own `ioredis` connection. Postgres has a hard
 * `max_connections` ceiling; ten independent connection pools from one
 * apps/core process (even before counting multiple replicas) is the
 * kind of thing that works fine in development and becomes an incident
 * under real production load. Declared here once, as singletons, this
 * is now exactly one PrismaClient and one ioredis connection per
 * apps/core process, shared by every module that needs them.
 */
@Global()
@Module({
  providers: [PrismaService, RedisService, AuditLogService],
  exports: [PrismaService, RedisService, AuditLogService],
})
export class CommonModule {}
