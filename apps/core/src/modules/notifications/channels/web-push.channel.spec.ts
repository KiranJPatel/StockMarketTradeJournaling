const setVapidDetailsMock = jest.fn();
const sendNotificationMock = jest.fn().mockResolvedValue({ statusCode: 201 });

jest.mock("web-push", () => ({
  __esModule: true,
  default: {
    setVapidDetails: (...args: unknown[]) => setVapidDetailsMock(...args),
    sendNotification: (...args: unknown[]) => sendNotificationMock(...args),
  },
}));

import { WebPushChannel } from "./web-push.channel";

describe("WebPushChannel", () => {
  beforeEach(() => {
    setVapidDetailsMock.mockClear();
    sendNotificationMock.mockClear();
  });

  it("configures VAPID details on construction", () => {
    new WebPushChannel("public-key", "private-key", "ops@stockjournal.app");
    expect(setVapidDetailsMock).toHaveBeenCalledWith(
      "mailto:ops@stockjournal.app",
      "public-key",
      "private-key",
    );
  });

  it("sends the notification payload as JSON to the subscription endpoint", async () => {
    const channel = new WebPushChannel("public-key", "private-key", "ops@stockjournal.app");
    await channel.send(
      { endpoint: "https://push.example.com/abc", p256dhKey: "p256dh", authKey: "auth" },
      { title: "Tax report ready", body: "AY 2026-27 is ready." },
    );

    expect(sendNotificationMock).toHaveBeenCalledWith(
      { endpoint: "https://push.example.com/abc", keys: { p256dh: "p256dh", auth: "auth" } },
      JSON.stringify({ title: "Tax report ready", body: "AY 2026-27 is ready." }),
    );
  });
});
