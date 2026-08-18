// See identity.service.spec.ts's top-of-file comment for why these
// module paths are mocked rather than imported for real.
jest.mock("./prisma.service", () => ({ PrismaService: class {} }));
jest.mock("./audit-log.service", () => ({ AuditLogService: class {} }));

import { Injectable, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { CommonModule } from "./common.module";
import { PrismaService } from "./prisma.service";
import { RedisService } from "./redis.service";

/**
 * Two separate, otherwise-unrelated "feature modules" — standing in for
 * real ones like BrokerModule/TradesModule — each injecting
 * PrismaService and RedisService without listing them in their own
 * `providers` array, exactly like every real feature module does now.
 * If CommonModule's `@Global()` singleton behavior were somehow broken
 * (e.g. a future edit reintroduces a local `providers: [PrismaService]`
 * in one of them, silently shadowing the global one again — see
 * outbox.module.ts's own doc comment for why that's an easy mistake to
 * reintroduce by accident), these two services would end up holding
 * DIFFERENT instances, and this test would catch it.
 */
@Injectable()
class FakeFeatureServiceA {
  constructor(
    public readonly prisma: PrismaService,
    public readonly redis: RedisService,
  ) {}
}

@Injectable()
class FakeFeatureServiceB {
  constructor(
    public readonly prisma: PrismaService,
    public readonly redis: RedisService,
  ) {}
}

@Module({ providers: [FakeFeatureServiceA] })
class FakeModuleA {}

@Module({ providers: [FakeFeatureServiceB] })
class FakeModuleB {}

describe("CommonModule (@Global() singleton behavior)", () => {
  it("two independent feature modules resolve the SAME PrismaService instance", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        FakeModuleA,
        FakeModuleB,
      ],
    }).compile();

    const a = moduleRef.get(FakeFeatureServiceA);
    const b = moduleRef.get(FakeFeatureServiceB);

    expect(a.prisma).toBe(b.prisma);

    await a.redis.client.quit();
  });

  it("two independent feature modules resolve the SAME RedisService instance — one real ioredis connection, not one per module", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        CommonModule,
        FakeModuleA,
        FakeModuleB,
      ],
    }).compile();

    const a = moduleRef.get(FakeFeatureServiceA);
    const b = moduleRef.get(FakeFeatureServiceB);

    expect(a.redis).toBe(b.redis);

    await a.redis.client.quit();
  });

  it("CommonModule only needs to be imported once — importing it again from a second module doesn't create a second instance", async () => {
    @Module({ imports: [CommonModule], providers: [FakeFeatureServiceA] })
    class FakeModuleAWithOwnCommonImport {}
    @Module({ imports: [CommonModule], providers: [FakeFeatureServiceB] })
    class FakeModuleBWithOwnCommonImport {}

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        FakeModuleAWithOwnCommonImport,
        FakeModuleBWithOwnCommonImport,
      ],
    }).compile();

    const a = moduleRef.get(FakeFeatureServiceA);
    const b = moduleRef.get(FakeFeatureServiceB);

    expect(a.prisma).toBe(b.prisma);

    await a.redis.client.quit();
  });
});
