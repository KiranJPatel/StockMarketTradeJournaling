import { CorporateActionType, Trade } from "@stock-journal/shared";

export interface CorporateActionInput {
  symbol: string;
  actionType: CorporateActionType;
  ratioFrom: number | null;
  ratioTo: number | null;
  exDate: string;
}

export interface ProposedAdjustment {
  tradeId: string;
  originalQuantity: number;
  originalPrice: number;
  proposedQuantity: number;
  proposedPrice: number;
  /** True when the ratio doesn't evenly divide this specific trade's
   * quantity — e.g. 7 shares through a 2:3 bonus. Real brokers cash-settle
   * the fractional entitlement rather than holding a partial share; we
   * don't attempt to model that settlement here, we just flag it so the
   * accept/reject UI surfaces it for the user to resolve manually instead
   * of silently rounding on their behalf. */
  isFractional: boolean;
}

/** DIVIDEND is cash income, not a position restatement — it never
 * produces a quantity/price adjustment on a trade. Only SPLIT and BONUS
 * do, and both use identical ratio math: a corporate action is a
 * "multiply holdings, divide cost basis" event either way. */
export function isPositionAdjustingAction(actionType: CorporateActionType): boolean {
  return actionType === "SPLIT" || actionType === "BONUS";
}

/** A trade needs restating only if it was executed before the corporate
 * action took effect — a trade dated on/after the ex-date already
 * reflects post-action terms. */
export function isTradeAffectedByAction(trade: Pick<Trade, "symbol" | "tradedAt">, action: CorporateActionInput): boolean {
  return (
    trade.symbol === action.symbol &&
    isPositionAdjustingAction(action.actionType) &&
    new Date(trade.tradedAt).getTime() < new Date(action.exDate).getTime()
  );
}

const ROUNDING_EPSILON = 1e-9;

/** Core ratio math: quantity scales by ratioTo/ratioFrom, price scales
 * inversely by ratioFrom/ratioTo, so quantity × price (total position
 * value) is preserved to within floating-point rounding — a 1:2 split on
 * 10 shares @ ₹1000 becomes 20 shares @ ₹500, same ₹10,000 either way. */
export function computeAdjustedQuantityAndPrice(
  quantity: number,
  price: number,
  ratioFrom: number,
  ratioTo: number,
): { quantity: number; price: number; isFractional: boolean } {
  if (ratioFrom <= 0 || ratioTo <= 0) {
    throw new Error(`Invalid corporate action ratio ${ratioFrom}:${ratioTo} — both sides must be positive`);
  }
  const rawQuantity = quantity * (ratioTo / ratioFrom);
  const roundedQuantity = Math.round(rawQuantity);
  const isFractional = Math.abs(rawQuantity - roundedQuantity) > ROUNDING_EPSILON;

  return {
    quantity: isFractional ? rawQuantity : roundedQuantity,
    price: price * (ratioFrom / ratioTo),
    isFractional,
  };
}

/**
 * Proposes an adjustment for every affected trade in `trades`, given one
 * corporate action. Pure and side-effect-free — the caller (a Temporal
 * activity) is responsible for persisting CorporateActionAdjustment rows
 * from the result and for actually applying them once accepted.
 */
export function proposeAdjustments(
  trades: Pick<Trade, "id" | "symbol" | "tradedAt" | "quantity" | "price">[],
  action: CorporateActionInput,
): ProposedAdjustment[] {
  if (!isPositionAdjustingAction(action.actionType)) return [];
  if (!action.ratioFrom || !action.ratioTo) {
    throw new Error(`${action.actionType} action for ${action.symbol} is missing ratioFrom/ratioTo`);
  }

  return trades
    .filter((trade) => isTradeAffectedByAction(trade, action))
    .map((trade) => {
      const adjusted = computeAdjustedQuantityAndPrice(
        trade.quantity,
        trade.price,
        action.ratioFrom!,
        action.ratioTo!,
      );
      return {
        tradeId: trade.id,
        originalQuantity: trade.quantity,
        originalPrice: trade.price,
        proposedQuantity: adjusted.quantity,
        proposedPrice: adjusted.price,
        isFractional: adjusted.isFractional,
      };
    });
}
