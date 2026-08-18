import webpush from "web-push";
import { NotificationPayload } from "../business-logic/templates";
import { NotificationChannel } from "./notification-channel";

export interface WebPushTarget {
  endpoint: string;
  p256dhKey: string;
  authKey: string;
}

/**
 * Target is a browser push subscription (see PushSubscription in the
 * schema — endpoint + keys captured client-side when the user grants
 * notification permission). Not exercised against a live browser/push
 * service in this environment. VAPID keys identify this server to the
 * push service (Chrome/Firefox's push infrastructure), not the
 * individual user — one keypair for the whole deployment, generated
 * once via `web-push generate-vapid-keys` and stored in env vars.
 */
export class WebPushChannel implements NotificationChannel<WebPushTarget> {
  constructor(vapidPublicKey: string, vapidPrivateKey: string, contactEmail: string) {
    webpush.setVapidDetails(`mailto:${contactEmail}`, vapidPublicKey, vapidPrivateKey);
  }

  async send(target: WebPushTarget, payload: NotificationPayload): Promise<void> {
    await webpush.sendNotification(
      {
        endpoint: target.endpoint,
        keys: { p256dh: target.p256dhKey, auth: target.authKey },
      },
      JSON.stringify(payload),
    );
  }
}
