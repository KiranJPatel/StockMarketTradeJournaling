import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventBusService } from "../../common/outbox/event-bus.service";
import { PrismaService } from "../../common/prisma.service";
import { renderNotification } from "./business-logic/templates";
import { buildEmailChannel, buildTelegramChannel, buildWebPushChannel } from "./channels/channel-factory";
import { EmailChannel } from "./channels/email.channel";
import { TelegramChannel } from "./channels/telegram.channel";
import { WebPushChannel } from "./channels/web-push.channel";

const SUBSCRIBED_EVENT_TYPES = [
  "broker_connection.connected",
  "broker_sync.completed",
  "corporate_action_adjustment.accepted",
  "corporate_action_adjustment.rejected",
  "tax_report.generated",
];

/**
 * A pure event-bus consumer — every event type it cares about was
 * already being published by Phase 2/3/4 code before this module
 * existed (see broker.service.ts, tax.service.ts, and apps/workflows'
 * broker-activities.ts for the publish sides). Adding notifications
 * required zero changes to how those events get published, which is
 * exactly the payoff of having built the outbox/event-bus pattern as
 * its own thing in Phase 2 rather than something broker-sync-specific.
 */
@Injectable()
export class NotificationDispatcherService implements OnModuleInit {
  private readonly logger = new Logger(NotificationDispatcherService.name);
  private emailChannel: EmailChannel | null = null;
  private webPushChannel: WebPushChannel | null = null;
  private telegramChannel: TelegramChannel | null = null;

  constructor(
    private readonly eventBus: EventBusService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.emailChannel = buildEmailChannel(this.config);
    this.webPushChannel = buildWebPushChannel(this.config);
    this.telegramChannel = buildTelegramChannel(this.config);

    for (const eventType of SUBSCRIBED_EVENT_TYPES) {
      this.eventBus.subscribe(eventType, (payload) => this.handleEvent(eventType, payload));
    }
  }

  private async handleEvent(eventType: string, payload: Record<string, unknown>): Promise<void> {
    const notification = renderNotification(eventType, payload);
    if (!notification) return; // no template registered for this event type

    const userId = payload.userId as string | undefined;
    if (!userId) {
      this.logger.warn(`Event "${eventType}" has no userId in its payload — cannot route a notification.`);
      return;
    }

    const preference = await this.prisma.notificationPreference.findUnique({ where: { userId } });
    // No preference row yet means the user hasn't visited notification
    // settings — email defaults to enabled at the DB level for new rows,
    // but with no row at all we conservatively send nothing rather than
    // guessing at defaults here.
    if (!preference) return;

    if (preference.emailEnabled && this.emailChannel) {
      await this.sendAndLog(userId, "EMAIL", eventType, async () => {
        const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
        await this.emailChannel!.send(user.email, notification);
      });
    }

    if (preference.webPushEnabled && this.webPushChannel) {
      const subscriptions = await this.prisma.pushSubscription.findMany({ where: { userId } });
      for (const sub of subscriptions) {
        await this.sendAndLog(userId, "WEB_PUSH", eventType, () =>
          this.webPushChannel!.send(
            { endpoint: sub.endpoint, p256dhKey: sub.p256dhKey, authKey: sub.authKey },
            notification,
          ),
        );
      }
    }

    if (preference.telegramEnabled && preference.telegramChatId && this.telegramChannel) {
      await this.sendAndLog(userId, "TELEGRAM", eventType, () =>
        this.telegramChannel!.send(preference.telegramChatId!, notification),
      );
    }
  }

  private async sendAndLog(
    userId: string,
    channel: "EMAIL" | "WEB_PUSH" | "TELEGRAM",
    eventType: string,
    send: () => Promise<void>,
  ): Promise<void> {
    try {
      await send();
      await this.prisma.notificationLog.create({
        data: { userId, channel, eventType, status: "SENT", sentAt: new Date() },
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Notification send failed (${channel}, ${eventType}, user ${userId}): ${errorMessage}`);
      await this.prisma.notificationLog.create({
        data: { userId, channel, eventType, status: "FAILED", errorMessage },
      });
    }
  }
}
