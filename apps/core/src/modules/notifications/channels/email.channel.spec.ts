const sendMailMock = jest.fn().mockResolvedValue({ messageId: "abc" });
const createTransportMock = jest.fn().mockReturnValue({ sendMail: sendMailMock });

jest.mock("nodemailer", () => ({
  __esModule: true,
  default: { createTransport: (...args: unknown[]) => createTransportMock(...args) },
  createTransport: (...args: unknown[]) => createTransportMock(...args),
}));

import { EmailChannel } from "./email.channel";

describe("EmailChannel", () => {
  beforeEach(() => {
    sendMailMock.mockClear();
    createTransportMock.mockClear();
  });

  it("configures the SMTP transport with the given settings", () => {
    new EmailChannel(
      { host: "smtp.example.com", port: 587, secure: false, user: "user", pass: "pass" },
      "noreply@stockjournal.app",
    );
    expect(createTransportMock).toHaveBeenCalledWith(
      expect.objectContaining({ host: "smtp.example.com", port: 587, secure: false }),
    );
  });

  it("sends mail with the notification title as subject and body as text", async () => {
    const channel = new EmailChannel(
      { host: "smtp.example.com", port: 587, secure: false, user: "user", pass: "pass" },
      "noreply@stockjournal.app",
    );
    await channel.send("trader@example.com", { title: "Broker connected", body: "All set." });

    expect(sendMailMock).toHaveBeenCalledWith({
      from: "noreply@stockjournal.app",
      to: "trader@example.com",
      subject: "Broker connected",
      text: "All set.",
    });
  });
});
