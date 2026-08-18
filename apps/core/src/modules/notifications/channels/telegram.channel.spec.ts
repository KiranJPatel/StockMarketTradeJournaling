import { TelegramApiError, TelegramChannel } from "./telegram.channel";

function jsonResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe("TelegramChannel.send", () => {
  it("posts to the bot's sendMessage endpoint with the chat id and formatted text", async () => {
    const fetchFn = jest.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const channel = new TelegramChannel("bot-token-123", fetchFn);

    await channel.send("chat-1", { title: "Broker connected", body: "Your ZERODHA account is now connected." });

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/botbot-token-123/sendMessage");
    const body = JSON.parse(init.body as string);
    expect(body.chat_id).toBe("chat-1");
    expect(body.parse_mode).toBe("MarkdownV2");
    expect(body.text).toContain("Broker connected");
  });

  it("escapes MarkdownV2 special characters so the message isn't rejected as invalid markdown", async () => {
    const fetchFn = jest.fn().mockResolvedValue(jsonResponse({ ok: true }));
    const channel = new TelegramChannel("token", fetchFn);

    await channel.send("chat-1", { title: "Report ready!", body: "AY 2026-27 (final)." });

    const [, init] = fetchFn.mock.calls[0];
    const body = JSON.parse(init.body as string);
    // '!' , '-', '(', ')', '.' are all reserved in MarkdownV2 and must be escaped
    expect(body.text).toContain("ready\\!");
    expect(body.text).toContain("2026\\-27");
    expect(body.text).toContain("\\(final\\)");
  });

  it("throws TelegramApiError with the API's description on failure", async () => {
    const fetchFn = jest
      .fn()
      .mockResolvedValue(jsonResponse({ ok: false, description: "chat not found" }, 400));
    const channel = new TelegramChannel("token", fetchFn);

    await expect(channel.send("bad-chat", { title: "x", body: "y" })).rejects.toThrow(TelegramApiError);
    await expect(channel.send("bad-chat", { title: "x", body: "y" })).rejects.toThrow(/chat not found/);
  });
});
