import { condition, defineSignal, proxyActivities, setHandler, workflowInfo } from "@temporalio/workflow";
import { USER_DECISION_SIGNAL_NAME, UserDecisionSignalPayload } from "@stock-journal/domain-logic";
import type * as activities from "../activities/corporate-action-activities";

const { proposeAdjustmentsActivity, applyAdjustmentDecisionActivity, markCorporateActionCompleteActivity } =
  proxyActivities<typeof activities>({
    startToCloseTimeout: "2 minutes",
    retry: {
      initialInterval: "1s",
      backoffCoefficient: 2,
      maximumInterval: "30s",
      maximumAttempts: 5,
    },
  });

export const userAdjustmentDecisionSignal = defineSignal<[UserDecisionSignalPayload]>(
  USER_DECISION_SIGNAL_NAME,
);

export interface CorporateActionReconciliationWorkflowInput {
  corporateActionId: string;
}

export async function corporateActionReconciliationWorkflow(
  input: CorporateActionReconciliationWorkflowInput,
): Promise<void> {
  const workflowId = workflowInfo().workflowId;
  const { adjustmentIds } = await proposeAdjustmentsActivity({
    corporateActionId: input.corporateActionId,
    workflowId,
  });

  if (adjustmentIds.length === 0) {
    await markCorporateActionCompleteActivity(input.corporateActionId);
    return;
  }

  // Signal handlers in Temporal must stay synchronous with respect to the
  // workflow's completion tracking — if the handler itself kicked off
  // `applyAdjustmentDecisionActivity` and returned without awaiting it,
  // the workflow could reach "all signals received" and complete before
  // that activity's write actually finished. So the handler does nothing
  // but enqueue; the main workflow body below is what awaits activities,
  // with `condition()` used only to wake up when there's new work.
  const queue: UserDecisionSignalPayload[] = [];
  const claimed = new Set<string>(); // dedupes a re-delivered signal for the same adjustment

  setHandler(userAdjustmentDecisionSignal, (payload) => {
    if (!adjustmentIds.includes(payload.adjustmentId) || claimed.has(payload.adjustmentId)) {
      return;
    }
    claimed.add(payload.adjustmentId);
    queue.push(payload);
  });

  let completedCount = 0;
  while (completedCount < adjustmentIds.length) {
    // Deliberately no timeout on this wait — see this workflow's whole
    // reason for existing (architecture doc's Temporal-over-BullMQ
    // rationale): sitting idle for however long a human takes to decide
    // costs nothing but a durable-state row, and resumes exactly here on
    // the next signal. Add an explicit `sleep(...)` race here if a
    // business timeout is ever needed — don't let one creep in silently.
    await condition(() => queue.length > 0);
    const batch = queue.splice(0, queue.length);
    await Promise.all(
      batch.map((payload) =>
        applyAdjustmentDecisionActivity({ adjustmentId: payload.adjustmentId, decision: payload.decision }),
      ),
    );
    completedCount += batch.length;
  }

  await markCorporateActionCompleteActivity(input.corporateActionId);
}
