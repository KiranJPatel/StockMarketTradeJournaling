import { NotificationPayload } from "../business-logic/templates";
import { NotificationChannel } from "./notification-channel";

const DEFAULT_BASE_URL = "https://api.telegram.org";

export class TelegramApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

/** Target is the recipient's Telegram chat ID (obtained when they start
 * a conversation with the bot — see NotificationPreference.telegramChatId).
 * Same fetchFn-injection pattern as the broker adapters in
 * packages/domain-logic, for the same reason: real HTTP calls, fully
 * unit-testable without live network access. */
export class TelegramChannel implements NotificationChannel<string> {
  constructor(
    private readonly botToken: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly baseUrl: string = DEFAULT_BASE_URL,
  ) {}

  async send(chatId: string, payload: NotificationPayload): Promise<void> {
    const response = await this.fetchFn(`${this.baseUrl}/bot${this.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: `*${escapeMarkdown(payload.title)}*\n${escapeMarkdown(payload.body)}`,
        parse_mode: "MarkdownV2",
      }),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { description?: string };
      throw new TelegramApiError(body.description ?? "Telegram sendMessage failed", response.status);
    }
  }
}

/** Telegram's MarkdownV2 requires escaping a specific set of characters
 * anywhere they appear as literal text, or the API rejects the whole
 * message as invalid markdown. */
function escapeMarkdown(text: string): string {
  return text.replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}
