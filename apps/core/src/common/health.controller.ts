import { Controller, Get, HttpException, HttpStatus } from "@nestjs/common";
import { PrismaService } from "./prisma.service";
import { RedisService } from "./redis.service";

@Controller("health")
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Liveness — "is the process up at all". Deliberately checks nothing
   * beyond that: a slow/unreachable dependency should make the READINESS
   * check fail (so the orchestrator stops routing traffic here), not the
   * liveness check (which would make it kill and restart a process that
   * was actually fine — the standard k8s liveness-vs-readiness mistake
   * this split exists to avoid). */
  @Get()
  liveness() {
    return { status: "ok", timestamp: new Date().toISOString() };
  }

  /** Readiness — "can this instance actually serve traffic right now".
   * Pings both hard dependencies directly rather than trusting that
   * "the process started" implies "the DB/Redis are reachable" — a
   * network partition or a dependency restarting mid-deploy are exactly
   * the cases a rolling deploy's readiness probe needs to catch, so a
   * load balancer stops sending this instance traffic until both come
   * back. Failing the whole check on either dependency being down is
   * deliberate: TAX/broker-sync work needs Postgres, and rate limiting
   * (RedisRateLimitGuard) needs Redis — this app isn't meaningfully
   * "ready" without both. */
  @Get("ready")
  async readiness() {
    const [dbOk, redisOk] = await Promise.all([this.checkDatabase(), this.checkRedis()]);

    if (!dbOk || !redisOk) {
      throw new HttpException(
        {
          status: "unavailable",
          database: dbOk ? "ok" : "unreachable",
          redis: redisOk ? "ok" : "unreachable",
        },
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    return { status: "ok", database: "ok", redis: "ok", timestamp: new Date().toISOString() };
  }

  private async checkDatabase(): Promise<boolean> {
    try {
      await this.prisma.$queryRawUnsafe("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  private async checkRedis(): Promise<boolean> {
    try {
      const pong = await this.redis.client.ping();
      return pong === "PONG";
    } catch {
      return false;
    }
  }
}
