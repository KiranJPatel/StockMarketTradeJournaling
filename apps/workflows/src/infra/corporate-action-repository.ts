import { randomUUID } from "node:crypto";
import { CorporateActionType } from "@stock-journal/shared";
import { getPool } from "./db";

export interface CorporateActionRow {
  id: string;
  symbol: string;
  actionType: CorporateActionType;
  ratioFrom: number | null;
  ratioTo: number | null;
  exDate: string;
}

export async function getCorporateAction(id: string): Promise<CorporateActionRow | null> {
  const result = await getPool().query(
    `SELECT id, symbol, action_type, ratio_from, ratio_to, ex_date FROM corporate_actions WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    symbol: row.symbol,
    actionType: row.action_type,
    ratioFrom: row.ratio_from,
    ratioTo: row.ratio_to,
    exDate: (row.ex_date as Date).toISOString(),
  };
}

export interface AffectedTradeRow {
  id: string;
  userId: string;
  symbol: string;
  tradedAt: string;
  quantity: number;
  price: number;
}

/** Corporate actions are market-wide — this deliberately queries across
 * ALL users, unlike every other query in this app. It's an internal
 * system operation triggered by CorporateActionReconciliationWorkflow,
 * never by a user-scoped request. */
export async function getAllTradesForSymbol(symbol: string): Promise<AffectedTradeRow[]> {
  const result = await getPool().query(
    `SELECT id, user_id, symbol, traded_at, quantity, price FROM trades WHERE symbol = $1`,
    [symbol],
  );
  return result.rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    symbol: row.symbol,
    tradedAt: (row.traded_at as Date).toISOString(),
    quantity: Number(row.quantity),
    price: Number(row.price),
  }));
}

export async function createAdjustment(params: {
  corporateActionId: string;
  userId: string;
  tradeId: string;
  workflowId: string;
  proposedQuantity: number;
  proposedPrice: number;
}): Promise<string> {
  const id = randomUUID();
  await getPool().query(
    `INSERT INTO corporate_action_adjustments
       (id, corporate_action_id, user_id, trade_id, workflow_id, proposed_quantity, proposed_price)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (corporate_action_id, trade_id) DO NOTHING`,
    [
      id,
      params.corporateActionId,
      params.userId,
      params.tradeId,
      params.workflowId,
      params.proposedQuantity,
      params.proposedPrice,
    ],
  );
  const existing = await getPool().query(
    `SELECT id FROM corporate_action_adjustments WHERE corporate_action_id = $1 AND trade_id = $2`,
    [params.corporateActionId, params.tradeId],
  );
  return existing.rows[0].id as string;
}

export interface AdjustmentRow {
  id: string;
  tradeId: string;
  userId: string;
  proposedQuantity: number;
  proposedPrice: number;
  status: string;
}

export async function getAdjustment(id: string): Promise<AdjustmentRow | null> {
  const result = await getPool().query(
    `SELECT id, trade_id, user_id, proposed_quantity, proposed_price, status
     FROM corporate_action_adjustments WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    tradeId: row.trade_id,
    userId: row.user_id,
    proposedQuantity: Number(row.proposed_quantity),
    proposedPrice: Number(row.proposed_price),
    status: row.status,
  };
}

export async function markAdjustmentStatus(
  id: string,
  status: "ACCEPTED" | "REJECTED" | "AUTO_APPLIED",
): Promise<void> {
  await getPool().query(
    `UPDATE corporate_action_adjustments SET status = $2, decided_at = now() WHERE id = $1`,
    [id, status],
  );
}

/** Permanently restates a trade's quantity/price — only ever called after
 * a PENDING adjustment is ACCEPTED (or auto-applied). This is the one
 * place in the whole system a trade's core financial fields change after
 * the fact outside the user directly editing it themselves. */
export async function applyAdjustmentToTrade(params: {
  tradeId: string;
  userId: string;
  quantity: number;
  price: number;
}): Promise<void> {
  await getPool().query(
    `UPDATE trades SET quantity = $3, price = $4, updated_at = now() WHERE id = $1 AND user_id = $2`,
    [params.tradeId, params.userId, params.quantity, params.price],
  );
}

export async function markCorporateActionStatus(
  id: string,
  status: "DETECTED" | "PROCESSING" | "COMPLETED",
): Promise<void> {
  await getPool().query(`UPDATE corporate_actions SET status = $2 WHERE id = $1`, [id, status]);
}
