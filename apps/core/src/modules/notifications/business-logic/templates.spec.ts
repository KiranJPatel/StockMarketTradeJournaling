import {
  renderAdjustmentDecisionNotification,
  renderBrokerConnectedNotification,
  renderBrokerSyncCompletedNotification,
  renderNotification,
  renderTaxReportReadyNotification,
} from "./templates";

describe("renderBrokerSyncCompletedNotification", () => {
  it("pluralizes 'trade' correctly for exactly one inserted trade", () => {
    const result = renderBrokerSyncCompletedNotification({ inserted: 1, updated: 0, skipped: 0 });
    expect(result.body).toContain("1 new trade imported");
    expect(result.body).not.toContain("trades imported");
  });

  it("pluralizes for zero or multiple trades", () => {
    expect(renderBrokerSyncCompletedNotification({ inserted: 0, updated: 0, skipped: 0 }).body).toContain(
      "0 new trades imported",
    );
    expect(renderBrokerSyncCompletedNotification({ inserted: 5, updated: 0, skipped: 0 }).body).toContain(
      "5 new trades imported",
    );
  });

  it("mentions matched/updated trades only when there are any", () => {
    const withUpdates = renderBrokerSyncCompletedNotification({ inserted: 2, updated: 3, skipped: 0 });
    expect(withUpdates.body).toContain("3 matched to existing entries");

    const withoutUpdates = renderBrokerSyncCompletedNotification({ inserted: 2, updated: 0, skipped: 0 });
    expect(withoutUpdates.body).not.toContain("matched to existing entries");
  });
});

describe("renderBrokerConnectedNotification", () => {
  it("includes the broker name", () => {
    expect(renderBrokerConnectedNotification({ broker: "ZERODHA" }).body).toContain("ZERODHA");
  });
});

describe("renderAdjustmentDecisionNotification", () => {
  it("reflects the decision made", () => {
    expect(renderAdjustmentDecisionNotification({ decision: "accepted" }).body).toContain("accepted");
    expect(renderAdjustmentDecisionNotification({ decision: "rejected" }).body).toContain("rejected");
  });
});

describe("renderTaxReportReadyNotification", () => {
  it("includes the assessment year", () => {
    expect(renderTaxReportReadyNotification({ assessmentYear: "2026-27" }).body).toContain("2026-27");
  });
});

describe("renderNotification (dispatcher)", () => {
  it("routes each known event type to its template", () => {
    expect(renderNotification("broker_connection.connected", { broker: "ZERODHA" })).not.toBeNull();
    expect(renderNotification("broker_sync.completed", { inserted: 1, updated: 0, skipped: 0 })).not.toBeNull();
    expect(renderNotification("corporate_action_adjustment.accepted", {})).not.toBeNull();
    expect(renderNotification("corporate_action_adjustment.rejected", {})).not.toBeNull();
    expect(renderNotification("tax_report.generated", { assessmentYear: "2026-27" })).not.toBeNull();
  });

  it("returns null for an unrecognized event type rather than throwing", () => {
    expect(renderNotification("some.unknown.event", {})).toBeNull();
  });
});
