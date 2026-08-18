import { Module } from "@nestjs/common";
import { OutboxModule } from "../../common/outbox/outbox.module";
import { BrokerController } from "./broker.controller";
import { BrokerService } from "./broker.service";
import { encryptionServiceFactory, kmsProviderFactory } from "./crypto/kms.providers";
import { TemporalClientService } from "./temporal-client.service";
import { TotpStepUpGuard } from "./totp-step-up.guard";

// PrismaService/RedisService/AuditLogService come from the @Global()
// CommonModule (imported once in AppModule) — not redeclared here. See
// CommonModule's doc comment for why that matters beyond style.
@Module({
  imports: [OutboxModule],
  controllers: [BrokerController],
  providers: [BrokerService, TemporalClientService, TotpStepUpGuard, kmsProviderFactory, encryptionServiceFactory],
  exports: [BrokerService],
})
export class BrokerModule {}
