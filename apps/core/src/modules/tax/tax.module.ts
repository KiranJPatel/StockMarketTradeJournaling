import { Module } from "@nestjs/common";
import { OutboxModule } from "../../common/outbox/outbox.module";
import { TaxController } from "./tax.controller";
import { TaxService } from "./tax.service";

// PrismaService/RedisService come from the @Global() CommonModule
// (imported once in AppModule) — not redeclared here.
@Module({
  imports: [OutboxModule],
  controllers: [TaxController],
  providers: [TaxService],
})
export class TaxModule {}
