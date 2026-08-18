/**
 * Temporal treats a workflow ID as a natural idempotency key: starting a
 * workflow with an ID that's already running (or, depending on the
 * configured ID reuse policy, already completed) is rejected rather than
 * spawning a duplicate. Architecture doc §19/§22 leans on this
 * deliberately ("dedup via workflow-ID-per-connection") instead of
 * building app-level locking — so the ID must be BUILT THE SAME WAY every
 * time for the same logical operation. These functions are that single
 * source of truth; apps/core (starting workflows) and apps/workflows
 * (the workflows themselves, for self-reference/logging) both import
 * from here rather than each formatting the string independently.
 */

/** One sync workflow per (connection, calendar day) — a user mashing
 * "sync now" five times today all collapse onto the same workflow;
 * tomorrow gets a fresh one. `dayKey` is caller-supplied (not
 * `new Date()` computed in here) so tests and callers stay in control of
 * "today" instead of this function being wall-clock-dependent. */
export function buildSyncWorkflowId(brokerConnectionId: string, dayKey: string): string {
  return `broker-sync:${brokerConnectionId}:${dayKey}`;
}

/** One reconciliation workflow per corporate action — every affected
 * user's adjustment proposal and accept/reject signal routes through the
 * same workflow instance for that action. */
export function buildReconciliationWorkflowId(corporateActionId: string): string {
  return `corporate-action-reconciliation:${corporateActionId}`;
}

export const USER_DECISION_SIGNAL_NAME = "userAdjustmentDecision";

export interface UserDecisionSignalPayload {
  adjustmentId: string;
  decision: "ACCEPTED" | "REJECTED";
}

/** YYYY-MM-DD in IST, matching how NSE actually delimits a trading day —
 * a sync triggered at 11pm IST and one at 1am IST the "next" UTC day
 * should still collapse to the same workflow if it's the same IST
 * calendar day. */
export function istDayKey(date: Date): string {
  const istMs = date.getTime() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}
