import { log, proxyActivities, workflowInfo } from "@temporalio/workflow";
import type * as activities from "../activities/broker-activities";

const { createSyncRunActivity, fetchTradesFromBrokerActivity, resolveAndPersistTradesActivity, finalizeSyncRunActivity } =
  proxyActivities<typeof activities>({
    startToCloseTimeout: "2 minutes",
    retry: {
      initialInterval: "1s",
      backoffCoefficient: 2,
      maximumInterval: "30s",
      maximumAttempts: 5,
    },
  });

export interface BrokerSyncWorkflowInput {
  brokerConnectionId: string;
  userId: string;
}

/**
 * Started by apps/core's BrokerService.triggerSync with a deterministic
 * workflow ID (see domain-logic's buildSyncWorkflowId) so a duplicate
 * trigger for the same connection/day is a Temporal-level no-op rather
 * than something this workflow needs to guard against itself.
 *
 * All actual I/O — decrypting the token, calling Zerodha, writing to
 * Postgres — happens in the proxied activities, never in this function
 * body, which is what keeps this workflow deterministic and replay-safe.
 */
export async function brokerSyncWorkflow(input: BrokerSyncWorkflowInput): Promise<void> {
  const workflowId = workflowInfo().workflowId;
  const { syncRunId } = await createSyncRunActivity({ ...input, workflowId });

  try {
    const { trades } = await fetchTradesFromBrokerActivity({ ...input, workflowId });
    const result = await resolveAndPersistTradesActivity({
      userId: input.userId,
      brokerConnectionId: input.brokerConnectionId,
      trades,
    });

    await finalizeSyncRunActivity({
      syncRunId,
      status: "SUCCEEDED",
      tradesFetched: trades.length,
      tradesInserted: result.inserted,
      tradesUpdated: result.updated,
      tradesSkipped: result.skipped,
    });
  } catch (error) {
    log.error("Broker sync failed", { brokerConnectionId: input.brokerConnectionId, error });
    await finalizeSyncRunActivity({
      syncRunId,
      status: "FAILED",
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
