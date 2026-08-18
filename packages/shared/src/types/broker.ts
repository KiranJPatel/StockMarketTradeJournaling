export const BROKER_NAMES = ["ZERODHA", "UPSTOX", "ANGEL_ONE", "FIVEPAISA", "IIFL"] as const;
export type BrokerName = (typeof BROKER_NAMES)[number];

export type BrokerConnectionStatus =
  | "PENDING_AUTH"
  | "ACTIVE"
  | "AUTH_EXPIRED"
  | "REVOKED"
  | "ERROR";

/** What the client ever sees of a broker connection — deliberately has no
 * token fields at all, not even redacted placeholders. See
 * ResponseDenylistInterceptor in apps/core for the defense-in-depth layer
 * that strips token fields even if a service accidentally included them;
 * this type is the "shouldn't have been possible to send" layer. */
export interface BrokerConnectionSummary {
  id: string;
  broker: BrokerName;
  status: BrokerConnectionStatus;
  externalUserId: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
}

export type SyncRunStatus = "RUNNING" | "SUCCEEDED" | "FAILED";

export interface SyncRun {
  id: string;
  brokerConnectionId: string;
  workflowId: string;
  status: SyncRunStatus;
  tradesFetched: number;
  tradesInserted: number;
  tradesUpdated: number;
  tradesSkipped: number;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export type CorporateActionType = "SPLIT" | "BONUS" | "DIVIDEND";

export interface CorporateAction {
  id: string;
  symbol: string;
  actionType: CorporateActionType;
  ratioFrom: number | null;
  ratioTo: number | null;
  amountPerShare: number | null;
  exDate: string;
}

export type AdjustmentStatus = "PENDING" | "ACCEPTED" | "REJECTED" | "AUTO_APPLIED";

export interface CorporateActionAdjustment {
  id: string;
  corporateActionId: string;
  tradeId: string;
  proposedQuantity: number;
  proposedPrice: number;
  status: AdjustmentStatus;
  decidedAt: string | null;
  createdAt: string;
  /** Denormalized for the accept/reject UI so it doesn't need a second
   * fetch per row just to show what's being proposed. */
  corporateAction: Pick<CorporateAction, "symbol" | "actionType" | "ratioFrom" | "ratioTo" | "exDate">;
  trade: { symbol: string; quantity: number; price: number; tradedAt: string };
}
