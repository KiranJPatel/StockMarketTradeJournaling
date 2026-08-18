import {
  computeAdjustedQuantityAndPrice,
  isPositionAdjustingAction,
  isTradeAffectedByAction,
  proposeAdjustments,
} from "./adjustment";
import { CorporateActionInput } from "./adjustment";

describe("isPositionAdjustingAction", () => {
  it("SPLIT and BONUS adjust positions; DIVIDEND does not", () => {
    expect(isPositionAdjustingAction("SPLIT")).toBe(true);
    expect(isPositionAdjustingAction("BONUS")).toBe(true);
    expect(isPositionAdjustingAction("DIVIDEND")).toBe(false);
  });
});

describe("isTradeAffectedByAction", () => {
  const action: CorporateActionInput = {
    symbol: "INFY",
    actionType: "SPLIT",
    ratioFrom: 1,
    ratioTo: 2,
    exDate: "2026-06-01T00:00:00.000Z",
  };

  it("affects a trade before the ex-date for the same symbol", () => {
    expect(
      isTradeAffectedByAction({ symbol: "INFY", tradedAt: "2026-05-01T00:00:00.000Z" }, action),
    ).toBe(true);
  });

  it("does not affect a trade on or after the ex-date", () => {
    expect(
      isTradeAffectedByAction({ symbol: "INFY", tradedAt: "2026-06-01T00:00:00.000Z" }, action),
    ).toBe(false);
    expect(
      isTradeAffectedByAction({ symbol: "INFY", tradedAt: "2026-07-01T00:00:00.000Z" }, action),
    ).toBe(false);
  });

  it("does not affect a different symbol", () => {
    expect(
      isTradeAffectedByAction({ symbol: "TCS", tradedAt: "2026-05-01T00:00:00.000Z" }, action),
    ).toBe(false);
  });

  it("does not affect trades for a DIVIDEND action even before the ex-date", () => {
    const dividend: CorporateActionInput = { ...action, actionType: "DIVIDEND" };
    expect(
      isTradeAffectedByAction({ symbol: "INFY", tradedAt: "2026-05-01T00:00:00.000Z" }, dividend),
    ).toBe(false);
  });
});

describe("computeAdjustedQuantityAndPrice", () => {
  it("doubles quantity and halves price on a 1:2 split", () => {
    const result = computeAdjustedQuantityAndPrice(10, 1000, 1, 2);
    expect(result).toEqual({ quantity: 20, price: 500, isFractional: false });
  });

  it("preserves total position value (qty × price) across the adjustment", () => {
    const result = computeAdjustedQuantityAndPrice(7, 2450.75, 1, 5);
    expect(result.quantity * result.price).toBeCloseTo(7 * 2450.75, 6);
  });

  it("handles a bonus ratio the same way as a split (1:1 bonus = 2x holding)", () => {
    const result = computeAdjustedQuantityAndPrice(10, 500, 1, 2);
    expect(result.quantity).toBe(20);
    expect(result.price).toBe(250);
  });

  it("flags a fractional-entitlement result rather than silently rounding", () => {
    // 7 shares through a 2:3 bonus -> 10.5 shares, not a clean integer.
    const result = computeAdjustedQuantityAndPrice(7, 100, 2, 3);
    expect(result.isFractional).toBe(true);
    expect(result.quantity).toBeCloseTo(10.5, 6);
  });

  it("does not flag a clean result as fractional due to floating-point noise", () => {
    const result = computeAdjustedQuantityAndPrice(4, 100, 1, 5);
    expect(result.isFractional).toBe(false);
    expect(result.quantity).toBe(20);
  });

  it("rejects a non-positive ratio", () => {
    expect(() => computeAdjustedQuantityAndPrice(10, 100, 0, 2)).toThrow(/positive/);
    expect(() => computeAdjustedQuantityAndPrice(10, 100, 1, -1)).toThrow(/positive/);
  });
});

describe("proposeAdjustments", () => {
  const trades = [
    { id: "t1", symbol: "INFY", tradedAt: "2026-05-01T00:00:00.000Z", quantity: 10, price: 1000 },
    { id: "t2", symbol: "INFY", tradedAt: "2026-07-01T00:00:00.000Z", quantity: 5, price: 1600 }, // after ex-date
    { id: "t3", symbol: "TCS", tradedAt: "2026-05-01T00:00:00.000Z", quantity: 3, price: 3000 }, // different symbol
  ];

  it("proposes adjustments only for affected trades", () => {
    const action: CorporateActionInput = {
      symbol: "INFY",
      actionType: "SPLIT",
      ratioFrom: 1,
      ratioTo: 2,
      exDate: "2026-06-01T00:00:00.000Z",
    };
    const proposals = proposeAdjustments(trades, action);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      tradeId: "t1",
      originalQuantity: 10,
      originalPrice: 1000,
      proposedQuantity: 20,
      proposedPrice: 500,
    });
  });

  it("returns no proposals for a DIVIDEND action", () => {
    const action: CorporateActionInput = {
      symbol: "INFY",
      actionType: "DIVIDEND",
      ratioFrom: null,
      ratioTo: null,
      exDate: "2026-06-01T00:00:00.000Z",
    };
    expect(proposeAdjustments(trades, action)).toEqual([]);
  });

  it("throws if a SPLIT/BONUS action is missing its ratio", () => {
    const action: CorporateActionInput = {
      symbol: "INFY",
      actionType: "SPLIT",
      ratioFrom: null,
      ratioTo: null,
      exDate: "2026-06-01T00:00:00.000Z",
    };
    expect(() => proposeAdjustments(trades, action)).toThrow(/ratioFrom\/ratioTo/);
  });
});
