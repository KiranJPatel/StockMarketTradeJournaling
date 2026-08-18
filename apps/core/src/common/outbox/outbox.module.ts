import { Module } from "@nestjs/common";
import { EventBusService } from "./event-bus.service";
import { OutboxDispatcherService } from "./outbox-dispatcher.service";
import { OutboxService } from "./outbox.service";

/**
 * EventBusService MUST be a single shared instance across the whole
 * app — a module that declared its own copy in `providers` (rather than
 * importing this module) would get Nest's default per-module DI
 * behavior: a SEPARATE instance, meaning any `subscribe()` calls made
 * against it would never see events `dispatch()`ed through
 * OutboxDispatcherService's instance. This module exists specifically
 * to prevent that — every module that publishes (BrokerModule, TaxModule)
 * or subscribes to (NotificationsModule) outbox events imports THIS
 * module and gets the one real instance, instead of each declaring
 * EventBusService/OutboxService as their own local provider.
 *
 * PrismaService is NOT declared here (it used to be, redundantly) —
 * CommonModule (`@Global()`, imported once in AppModule) is the single
 * source for it now. Redeclaring it here would have silently defeated
 * that: a module-local provider registration shadows a global one
 * within that module's own injection scope, so this module would have
 * kept minting its own separate PrismaClient/connection pool even after
 * CommonModule existed, had this line not been removed alongside it.
 */
@Module({
  providers: [EventBusService, OutboxService, OutboxDispatcherService],
  exports: [EventBusService, OutboxService],
})
export class OutboxModule {}
