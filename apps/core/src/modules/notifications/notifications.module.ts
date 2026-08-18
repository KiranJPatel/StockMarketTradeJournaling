import { Module } from "@nestjs/common";
import { OutboxModule } from "../../common/outbox/outbox.module";
import { NotificationDispatcherService } from "./notification-dispatcher.service";
import { NotificationPreferenceService } from "./notification-preference.service";
import { NotificationsController } from "./notifications.controller";

// PrismaService comes from the @Global() CommonModule (imported once in
// AppModule) — not redeclared here.
@Module({
  imports: [OutboxModule],
  controllers: [NotificationsController],
  providers: [NotificationPreferenceService, NotificationDispatcherService],
})
export class NotificationsModule {}
