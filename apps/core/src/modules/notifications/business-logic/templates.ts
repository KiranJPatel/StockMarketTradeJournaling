export interface NotificationPayload {
  title: string;
  body: string;
}

export function renderBrokerConnectedNotification(payload: { broker: string }): NotificationPayload {
  return { title: "Broker connected", body: `Your ${payload.broker} account is now connected.` };
}

export function renderBrokerSyncCompletedNotification(payload: {
  inserted: number;
  updated: number;
  skipped: number;
}): NotificationPayload {
  const tradeWord = payload.inserted === 1 ? "trade" : "trades";
  return {
    title: "Broker sync complete",
    body:
      `${payload.inserted} new ${tradeWord} imported` +
      (payload.updated > 0 ? `, ${payload.updated} matched to existing entries` : "") +
      ".",
  };
}

export function renderAdjustmentDecisionNotification(payload: {
  decision: "accepted" | "rejected";
}): NotificationPayload {
  return {
    title: "Corporate action update",
    body: `You ${payload.decision} a proposed corporate-action adjustment.`,
  };
}

export function renderTaxReportReadyNotification(payload: { assessmentYear: string }): NotificationPayload {
  return {
    title: "Tax report ready",
    body: `Your tax report for AY ${payload.assessmentYear} is ready to download.`,
  };
}

/**
 * Single entrypoint the dispatcher calls with whatever eventType/payload
 * came off the outbox — returns null for an event type with no
 * registered template rather than throwing, since the outbox is a
 * general-purpose bus other future consumers might publish to that
 * notifications was never meant to render (an unknown event type is not
 * this function's error to raise).
 */
export function renderNotification(
  eventType: string,
  payload: Record<string, unknown>,
): NotificationPayload | null {
  switch (eventType) {
    case "broker_connection.connected":
      return renderBrokerConnectedNotification(payload as { broker: string });
    case "broker_sync.completed":
      return renderBrokerSyncCompletedNotification(
        payload as { inserted: number; updated: number; skipped: number },
      );
    case "corporate_action_adjustment.accepted":
      return renderAdjustmentDecisionNotification({ decision: "accepted" });
    case "corporate_action_adjustment.rejected":
      return renderAdjustmentDecisionNotification({ decision: "rejected" });
    case "tax_report.generated":
      return renderTaxReportReadyNotification(payload as { assessmentYear: string });
    default:
      return null;
  }
}
