jest.mock("./prisma.service", () => ({ PrismaService: class {} }));

import { HttpException, HttpStatus } from "@nestjs/common";
import { HealthController } from "./health.controller";
import { PrismaService } from "./prisma.service";
import { RedisService } from "./redis.service";

describe("HealthController", () => {
  let prisma: any;
  let redis: any;
  let controller: HealthController;

  beforeEach(() => {
    prisma = new PrismaService();
    prisma.$queryRawUnsafe = jest.fn();
    redis = { client: { ping: jest.fn() } };
    controller = new HealthController(prisma, redis as unknown as RedisService);
  });

  describe("liveness", () => {
    it("always returns ok without touching any dependency", () => {
      const result = controller.liveness();
      expect(result.status).toBe("ok");
      expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
      expect(redis.client.ping).not.toHaveBeenCalled();
    });
  });

  describe("readiness", () => {
    it("returns ok when both Postgres and Redis are reachable", async () => {
      prisma.$queryRawUnsafe.mockResolvedValue([{ "?column?": 1 }]);
      redis.client.ping.mockResolvedValue("PONG");

      const result = await controller.readiness();

      expect(result).toMatchObject({ status: "ok", database: "ok", redis: "ok" });
    });

    it("returns 503 when Postgres is unreachable, even if Redis is fine", async () => {
      prisma.$queryRawUnsafe.mockRejectedValue(new Error("connection refused"));
      redis.client.ping.mockResolvedValue("PONG");

      await expect(controller.readiness()).rejects.toMatchObject({
        status: HttpStatus.SERVICE_UNAVAILABLE,
      });
    });

    it("returns 503 when Redis is unreachable, even if Postgres is fine", async () => {
      prisma.$queryRawUnsafe.mockResolvedValue([{ "?column?": 1 }]);
      redis.client.ping.mockRejectedValue(new Error("connection refused"));

      await expect(controller.readiness()).rejects.toThrow(HttpException);
    });

    it("reports which specific dependency failed in the error body", async () => {
      prisma.$queryRawUnsafe.mockRejectedValue(new Error("down"));
      redis.client.ping.mockResolvedValue("PONG");

      try {
        await controller.readiness();
        fail("expected readiness() to throw");
      } catch (error) {
        const response = (error as HttpException).getResponse() as any;
        expect(response.database).toBe("unreachable");
        expect(response.redis).toBe("ok");
      }
    });

    it("treats a non-PONG reply from Redis as unreachable", async () => {
      prisma.$queryRawUnsafe.mockResolvedValue([{ "?column?": 1 }]);
      redis.client.ping.mockResolvedValue("something-unexpected");

      await expect(controller.readiness()).rejects.toThrow(HttpException);
    });
  });
});
