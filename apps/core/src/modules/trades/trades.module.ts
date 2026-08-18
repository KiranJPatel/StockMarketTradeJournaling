import { Module } from "@nestjs/common";
import { TradesController } from "./trades.controller";
import { TradesService } from "./trades.service";

// PrismaService/RedisService come from the @Global() CommonModule
// (imported once in AppModule) — not redeclared here.
@Module({
  controllers: [TradesController],
  providers: [TradesService],
  exports: [TradesService],
})
export class TradesModule {}
