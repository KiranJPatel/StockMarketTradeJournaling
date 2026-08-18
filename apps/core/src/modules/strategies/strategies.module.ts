import { Module } from "@nestjs/common";
import { StrategiesController } from "./strategies.controller";
import { StrategiesService } from "./strategies.service";

// PrismaService/RedisService come from the @Global() CommonModule
// (imported once in AppModule) — not redeclared here.
@Module({
  controllers: [StrategiesController],
  providers: [StrategiesService],
})
export class StrategiesModule {}
