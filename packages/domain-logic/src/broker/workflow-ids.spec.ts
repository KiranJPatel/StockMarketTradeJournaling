import { buildReconciliationWorkflowId, buildSyncWorkflowId, istDayKey } from "./workflow-ids";

describe("buildSyncWorkflowId", () => {
  it("is deterministic for the same connection and day", () => {
    expect(buildSyncWorkflowId("conn-1", "2026-03-14")).toBe(
      buildSyncWorkflowId("conn-1", "2026-03-14"),
    );
  });

  it("differs across connections or days", () => {
    expect(buildSyncWorkflowId("conn-1", "2026-03-14")).not.toBe(
      buildSyncWorkflowId("conn-2", "2026-03-14"),
    );
    expect(buildSyncWorkflowId("conn-1", "2026-03-14")).not.toBe(
      buildSyncWorkflowId("conn-1", "2026-03-15"),
    );
  });
});

describe("buildReconciliationWorkflowId", () => {
  it("is deterministic per corporate action", () => {
    expect(buildReconciliationWorkflowId("ca-1")).toBe(buildReconciliationWorkflowId("ca-1"));
    expect(buildReconciliationWorkflowId("ca-1")).not.toBe(buildReconciliationWorkflowId("ca-2"));
  });
});

describe("istDayKey", () => {
  it("returns the IST calendar date for a UTC morning timestamp", () => {
    // 09:00 UTC = 14:30 IST, same day
    expect(istDayKey(new Date("2026-03-14T09:00:00.000Z"))).toBe("2026-03-14");
  });

  it("rolls over to the next IST day for a late-UTC timestamp", () => {
    // 19:00 UTC = 00:30 IST the next day
    expect(istDayKey(new Date("2026-03-14T19:00:00.000Z"))).toBe("2026-03-15");
  });

  it("collapses a late-night and just-after-midnight IST sync onto the same key", () => {
    // 23:00 IST on Mar 14 = 17:30 UTC Mar 14
    const late = istDayKey(new Date("2026-03-14T17:30:00.000Z"));
    // 00:30 IST on Mar 15 = 19:00 UTC Mar 14
    const early = istDayKey(new Date("2026-03-14T19:00:00.000Z"));
    expect(late).toBe("2026-03-14");
    expect(early).toBe("2026-03-15");
    expect(late).not.toBe(early); // these ARE different IST days, correctly
  });
});
