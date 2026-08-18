import nodemailer, { Transporter } from "nodemailer";
import { NotificationPayload } from "../business-logic/templates";
import { NotificationChannel } from "./notification-channel";

/** Target is the recipient's email address. Not exercised against a
 * live SMTP server in this environment — configured for a standard
 * SMTP transport (works with SES, SendGrid, Postmark, etc. via their
 * SMTP endpoints, not just a raw mail server) but never actually
 * send-tested here. */
export class EmailChannel implements NotificationChannel<string> {
  private readonly transporter: Transporter;

  constructor(
    smtpConfig: { host: string; port: number; secure: boolean; user: string; pass: string },
    private readonly fromAddress: string,
  ) {
    this.transporter = nodemailer.createTransport({
      host: smtpConfig.host,
      port: smtpConfig.port,
      secure: smtpConfig.secure,
      auth: { user: smtpConfig.user, pass: smtpConfig.pass },
    });
  }

  async send(emailAddress: string, payload: NotificationPayload): Promise<void> {
    await this.transporter.sendMail({
      from: this.fromAddress,
      to: emailAddress,
      subject: payload.title,
      text: payload.body,
    });
  }
}
