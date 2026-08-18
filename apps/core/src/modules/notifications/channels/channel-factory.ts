import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EmailChannel } from "./email.channel";
import { TelegramChannel } from "./telegram.channel";
import { WebPushChannel } from "./web-push.channel";

const logger = new Logger("NotificationChannels");

/** Each channel is genuinely optional infrastructure (unlike, say, KMS
 * for broker sync) — a deployment that hasn't configured SMTP yet
 * should still boot and work for everything else. Returns null rather
 * than throwing when config is missing; NotificationDispatcherService
 * checks for null before attempting to send on that channel. */
export function buildEmailChannel(config: ConfigService): EmailChannel | null {
  const host = config.get<string>("SMTP_HOST");
  if (!host) {
    logger.warn("SMTP_HOST not set — email notifications disabled.");
    return null;
  }
  return new EmailChannel(
    {
      host,
      port: config.get<number>("SMTP_PORT", 587),
      secure: config.get<string>("SMTP_SECURE", "false") === "true",
      user: config.getOrThrow<string>("SMTP_USER"),
      pass: config.getOrThrow<string>("SMTP_PASS"),
    },
    config.get<string>("SMTP_FROM_ADDRESS", "noreply@stockjournal.app"),
  );
}

export function buildWebPushChannel(config: ConfigService): WebPushChannel | null {
  const publicKey = config.get<string>("VAPID_PUBLIC_KEY");
  const privateKey = config.get<string>("VAPID_PRIVATE_KEY");
  if (!publicKey || !privateKey) {
    logger.warn("VAPID keys not set — web push notifications disabled.");
    return null;
  }
  return new WebPushChannel(publicKey, privateKey, config.get<string>("VAPID_CONTACT_EMAIL", "ops@stockjournal.app"));
}

export function buildTelegramChannel(config: ConfigService): TelegramChannel | null {
  const botToken = config.get<string>("TELEGRAM_BOT_TOKEN");
  if (!botToken) {
    logger.warn("TELEGRAM_BOT_TOKEN not set — Telegram notifications disabled.");
    return null;
  }
  return new TelegramChannel(botToken);
}
