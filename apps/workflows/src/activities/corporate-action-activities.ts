import { ApplicationFailure } from "@temporalio/activity";
import { proposeAdjustments } from "@stock-journal/domain-logic";
import * as repo from "../infra/corporate-action-repository";

export interface ProposeAdjustmentsInput {
  corporateActionId: string;
  workflowId: string;
}

export async function proposeAdjustmentsActivity(
  input: ProposeAdjustmentsInput,
): Promise<{ adjustmentIds: string[] }> {
  const action = await repo.getCorporateAction(input.corporateActionId);
  if (!action) {
    throw ApplicationFailure.nonRetryable(`Corporate action ${input.corporateActionId} not found`);
  }

  const trades = await repo.getAllTradesForSymbol(action.symbol);
  const proposals = proposeAdjustments(trades, action);

  const adjustmentIds: string[] = [];
  for (const proposal of proposals) {
    const trade = trades.find((t) => t.id === proposal.tradeId);
    if (!trade) continue; // shouldn't happen — proposeAdjustments only returns tradeIds it was given

    const id = await repo.createAdjustment({
      corporateActionId: input.corporateActionId,
      userId: trade.userId,
      tradeId: proposal.tradeId,
      workflowId: input.workflowId,
      proposedQuantity: proposal.proposedQuantity,
      proposedPrice: proposal.proposedPrice,
    });
    adjustmentIds.push(id);
  }

  await repo.markCorporateActionStatus(input.corporateActionId, "PROCESSING");
  return { adjustmentIds };
}

export interface ApplyDecisionInput {
  adjustmentId: string;
  decision: "ACCEPTED" | "REJECTED";
}

export async function applyAdjustmentDecisionActivity(input: ApplyDecisionInput): Promise<void> {
  const adjustment = await repo.getAdjustment(input.adjustmentId);
  if (!adjustment) {
    throw ApplicationFailure.nonRetryable(`Adjustment ${input.adjustmentId} not found`);
  }
  if (adjustment.status !== "PENDING") {
    // Already decided (e.g. a duplicate signal delivery) — idempotent no-op.
    return;
  }

  if (input.decision === "ACCEPTED") {
    await repo.applyAdjustmentToTrade({
      tradeId: adjustment.tradeId,
      userId: adjustment.userId,
      quantity: adjustment.proposedQuantity,
      price: adjustment.proposedPrice,
    });
  }

  await repo.markAdjustmentStatus(input.adjustmentId, input.decision);
}

export async function markCorporateActionCompleteActivity(corporateActionId: string): Promise<void> {
  await repo.markCorporateActionStatus(corporateActionId, "COMPLETED");
}
