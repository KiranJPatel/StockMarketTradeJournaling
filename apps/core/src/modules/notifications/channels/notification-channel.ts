import { NotificationPayload } from "../business-logic/templates";

export interface NotificationChannel<Target> {
  send(target: Target, payload: NotificationPayload): Promise<void>;
}
