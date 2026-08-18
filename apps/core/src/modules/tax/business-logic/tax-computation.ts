import { ClosedPosition } from "../../analytics/business-logic/pnl";

/**
 * ⚠️ NOT TAX ADVICE. This module implements a specific, defensible
 * interpretation of Indian tax treatment for retail equity/F&O trading
 * (speculative vs. non-speculative business income, capital gains
 * classification, F&O turnover per the ICAI guidance note), but tax law
 * changes with essentially every Union Budget, real cases have
 * complexities this doesn't model (e.g. a trader who elects to treat
 * equity delivery as business income rather than capital gains — this
 * always classifies it as capital gains), and none of this has been
 * reviewed by a chartered accountant. Every report generated from this
 * module should say so prominently, not just this source comment.
 *
 * Classification rules implemented:
 * - EQUITY_INTRADAY → Speculative Business Income (Section 43(5))
 * - FNO_FUTURES / FNO_OPTIONS → Non-Speculative Business Income
 * - EQUITY_DELIVERY → Capital Gains, split STCG/LTCG by holding period
 *   (the ruleset's holding-period threshold, 12 months for listed
 *   equity as of this writing)
 *
 * This treats ALL equity delivery as capital gains. Indian tax law
 * actually permits (under CBDT Circular 6/2016) a trader to instead
 * treat delivery-based equity as business income if they choose — that
 * election isn't modeled here at all, which is a real simplification a
 * CA-facing report needs to flag, not hide.
 */

export type IncomeHead =
  | "SPECULATIVE_BUSINESS"
  | "NON_SPECULATIVE_BUSINESS"
  | "SHORT_TERM_CAPITAL_GAINS"
  | "LONG_TERM_CAPITAL_GAINS";

/** Adds calendar months using proper month arithmetic (via
 * `setUTCMonth`, which normalizes correctly across different month
 * lengths and leap years) rather than an approximation like
 * `days / 30.44` — the STCG/LTCG boundary is an exact "more than N
 * calendar months" test, and an approximation can misclassify a
 * position that's genuinely within a few days of the boundary. */
function addMonthsUtc(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
}

/**
 * The holding-period test is "held for MORE THAN N months" — exactly N
 * months (to the day) is still short-term; N months and one day is
 * long-term. `holdingPeriodMonths` comes from the TaxRuleset in effect
 * for the report (12 for listed equity as of this writing, but this is
 * exactly the kind of number that's changed before and will again).
 */
export function classifyIncomeHead(
  position: Pick<ClosedPosition, "segment" | "entryDate" | "exitDate">,
  holdingPeriodMonths: number,
): IncomeHead {
  if (position.segment === "EQUITY_INTRADAY") return "SPECULATIVE_BUSINESS";
  if (position.segment === "FNO_FUTURES" || position.segment === "FNO_OPTIONS") {
    return "NON_SPECULATIVE_BUSINESS";
  }

  const entryDate = new Date(position.entryDate);
  const exitDate = new Date(position.exitDate);
  const thresholdDate = addMonthsUtc(entryDate, holdingPeriodMonths);

  return exitDate.getTime() > thresholdDate.getTime()
    ? "LONG_TERM_CAPITAL_GAINS"
    : "SHORT_TERM_CAPITAL_GAINS";
}

/**
 * F&O turnover per the ICAI Guidance Note on Tax Audit (used to
 * determine Section 44AB audit applicability):
 * - Futures: the absolute value of realized profit/loss on each closed
 *   position.
 * - Options: the SAME absolute-P&L figure, PLUS the premium received on
 *   the SELL leg of the position — this is the ICAI's revised guidance
 *   specifically added to prevent options-selling turnover from being
 *   understated relative to futures. Exactly one of a closed position's
 *   two legs (entry, exit) is always a sell — whichever one it is
 *   carries the premium.
 * Equity (delivery or intraday) does not contribute to F&O turnover at
 * all — this figure is specifically the F&O tax-audit-applicability
 * number, not a general "trading volume" statistic.
 */
export function computeTurnoverContribution(
  position: Pick<ClosedPosition, "segment" | "openSide" | "entryPrice" | "exitPrice" | "quantity" | "pnl">,
): number {
  if (position.segment !== "FNO_FUTURES" && position.segment !== "FNO_OPTIONS") return 0;

  const absolutePnl = Math.abs(position.pnl);
  if (position.segment === "FNO_FUTURES") return absolutePnl;

  const sellPremium =
    position.openSide === "SELL"
      ? position.entryPrice * position.quantity
      : position.exitPrice * position.quantity;

  return absolutePnl + sellPremium;
}

export interface TaxRulesetParams {
  holdingPeriodMonths: number;
  auditTurnoverThreshold: number;
  stcgRatePct: number;
  ltcgRatePct: number;
  ltcgExemptionThreshold: number;
}

export interface TaxBreakdownRow {
  symbol: string;
  segment: ClosedPosition["segment"];
  entryDate: string;
  exitDate: string;
  incomeHead: IncomeHead;
  pnl: number;
  turnoverContribution: number;
}

export interface TaxReportComputation {
  speculativeIncome: number;
  nonSpeculativeIncome: number;
  shortTermCapitalGains: number;
  longTermCapitalGains: number;
  fnoTurnover: number;
  /**
   * Simplified turnover-threshold check ONLY (Section 44AB). Real
   * audit-applicability also depends on presumptive-taxation election
   * and profit-margin thresholds (44AD) this does not model — treat a
   * `false` here as "no audit trigger from turnover alone," never as a
   * definitive "no audit needed."
   */
  auditApplicable: boolean;
  /** Estimated tax on shortTermCapitalGains/longTermCapitalGains above —
   * i.e. before any prior-year loss carryforward is applied. When
   * TaxService.generateReport has carryforward available, it computes a
   * SECOND figure (see afterSetOff/lossSetOff below) reflecting the
   * carryforward-reduced liability, which is the actually-owed estimate;
   * this field stays as the pre-carryforward baseline so a CA can see
   * both "what this year alone would owe" and "what carryforward saved". */
  estimatedStcgTax: number;
  estimatedLtcgTax: number;
  breakdown: TaxBreakdownRow[];
  /** Populated by TaxService (not this file — computeTaxReport has no
   * knowledge of a user's carryforward history, that's a cross-report
   * concern layered on top here) when prior-year losses or a same-year
   * cross-head set-off change the taxable amount. See
   * business-logic/loss-carryforward.ts for the full mechanism and its
   * NOT-TAX-ADVICE caveat. Absent entirely (not just empty) when there
   * was nothing to set off. */
  afterSetOff?: {
    speculativeIncome: number;
    nonSpeculativeIncome: number;
    shortTermCapitalGains: number;
    longTermCapitalGains: number;
    estimatedStcgTax: number;
    estimatedLtcgTax: number;
  };
  lossSetOff?: {
    consumedCarryforwards: Array<{
      carryforwardId: string;
      lossType: string;
      incurredAssessmentYear: string;
      consumedAmount: number;
    }>;
    newCarryforwards: Array<{ lossType: string; amount: number }>;
  };
}

/** Capital gains tax applies only to NET GAINS per head — a net loss in
 * either STCG or LTCG for the year owes zero tax on that head (losses
 * carry forward under separate rules this doesn't model), so both
 * computations floor at zero rather than producing a negative "tax". */
export function computeCapitalGainsTax(
  shortTermCapitalGains: number,
  longTermCapitalGains: number,
  ruleset: Pick<TaxRulesetParams, "stcgRatePct" | "ltcgRatePct" | "ltcgExemptionThreshold">,
): { estimatedStcgTax: number; estimatedLtcgTax: number } {
  const estimatedStcgTax =
    shortTermCapitalGains > 0 ? shortTermCapitalGains * (ruleset.stcgRatePct / 100) : 0;

  const taxableLtcg = Math.max(0, longTermCapitalGains - ruleset.ltcgExemptionThreshold);
  const estimatedLtcgTax = longTermCapitalGains > 0 ? taxableLtcg * (ruleset.ltcgRatePct / 100) : 0;

  return { estimatedStcgTax, estimatedLtcgTax };
}

export function computeTaxReport(
  positions: ClosedPosition[],
  ruleset: TaxRulesetParams,
): TaxReportComputation {
  let speculativeIncome = 0;
  let nonSpeculativeIncome = 0;
  let shortTermCapitalGains = 0;
  let longTermCapitalGains = 0;
  let fnoTurnover = 0;
  const breakdown: TaxBreakdownRow[] = [];

  for (const position of positions) {
    const incomeHead = classifyIncomeHead(position, ruleset.holdingPeriodMonths);
    const turnoverContribution = computeTurnoverContribution(position);
    fnoTurnover += turnoverContribution;

    switch (incomeHead) {
      case "SPECULATIVE_BUSINESS":
        speculativeIncome += position.pnl;
        break;
      case "NON_SPECULATIVE_BUSINESS":
        nonSpeculativeIncome += position.pnl;
        break;
      case "SHORT_TERM_CAPITAL_GAINS":
        shortTermCapitalGains += position.pnl;
        break;
      case "LONG_TERM_CAPITAL_GAINS":
        longTermCapitalGains += position.pnl;
        break;
    }

    breakdown.push({
      symbol: position.symbol,
      segment: position.segment,
      entryDate: position.entryDate,
      exitDate: position.exitDate,
      incomeHead,
      pnl: position.pnl,
      turnoverContribution,
    });
  }

  const { estimatedStcgTax, estimatedLtcgTax } = computeCapitalGainsTax(
    shortTermCapitalGains,
    longTermCapitalGains,
    ruleset,
  );

  return {
    speculativeIncome,
    nonSpeculativeIncome,
    shortTermCapitalGains,
    longTermCapitalGains,
    fnoTurnover,
    auditApplicable: fnoTurnover > ruleset.auditTurnoverThreshold,
    estimatedStcgTax,
    estimatedLtcgTax,
    breakdown,
  };
}
