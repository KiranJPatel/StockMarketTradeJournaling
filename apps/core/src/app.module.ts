import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { CommonModule } from "./common/common.module";
import { HealthController } from "./common/health.controller";
import { ResponseDenylistInterceptor } from "./common/interceptors/response-denylist.interceptor";
import { validateEnv } from "./config/validate-env";
import { AnalyticsModule } from "./modules/analytics/analytics.module";
import { BrokerModule } from "./modules/broker/broker.module";
import { CommunityModule } from "./modules/community/community.module";
import { IdentityModule } from "./modules/identity/identity.module";
import { JournalModule } from "./modules/journal/journal.module";
import { NotificationsModule } from "./modules/notifications/notifications.module";
import { StrategiesModule } from "./modules/strategies/strategies.module";
import { TaxModule } from "./modules/tax/tax.module";
import { TradesModule } from "./modules/trades/trades.module";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 120, // per IP, generous enough for normal dashboard polling
      },
    ]),
    // @Global() — see CommonModule's own doc comment. Imported once,
    // here, rather than by every feature module individually.
    CommonModule,
    IdentityModule,
    TradesModule,
    JournalModule,
    AnalyticsModule,
    BrokerModule,
    StrategiesModule,
    TaxModule,
    CommunityModule,
    NotificationsModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Applied globally, last-in-pipeline — see ResponseDenylistInterceptor
    // for why this exists as defense-in-depth on top of (not instead of)
    // careful DTO field selection in each service.
    { provide: APP_INTERCEPTOR, useClass: ResponseDenylistInterceptor },
  ],
})
export class AppModule {}
