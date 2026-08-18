/**
 * ⚠️ NOT TAX ADVICE — same posture as tax-computation.ts, extended to
 * loss set-off and carryforward (Income Tax Act sections 70–74,
 * commonly summarized as follows; not reviewed by a chartered
 * accountant, verify against current law before relying on this for an
 * actual filing).
 *
 * Set-off compatibility this module implements (who a loss in one head
 * is allowed to reduce, same year or via carryforward):
 * - Short-term capital loss (STCL) → short-term OR long-term capital
 *   gains.
 * - Long-term capital loss (LTCL) → long-term capital gains ONLY (a
 *   long-term loss can never reduce a short-term gain).
 * - Speculative business loss (intraday equity) → speculative business
 *   income ONLY.
 * - Non-speculative business loss (F&O) → speculative OR
 *   non-speculative business income (i.e. any business income), but
 *   never capital gains.
 *
 * Carryforward periods: 8 assessment years for STCL/LTCL/non-speculative
 * business loss, 4 for speculative business loss — counted as the N
 * assessment years immediately following the year the loss was first
 * computed (a loss incurred in AY 2026-27 remains usable through AY
 * 2034-35 for an 8-year head, or AY 2030-31 for speculative).
 *
 * Ordering when multiple loss vintages are available to absorb the same
 * gain: earliest-expiring first ("use it before you lose it") — this is
 * a policy choice this module makes, not something the Act mandates; a
 * taxpayer generally has some flexibility here in practice.
 */

export type LossType = "STCL" | "LTCL" | "SPECULATIVE" | "NON_SPECULATIVE";

const CARRYFORWARD_YEARS: Record<LossType, number> = {
  STCL: 8,
  LTCL: 8,
  SPECULATIVE: 4,
  NON_SPECULATIVE: 8,
};

/** "2026-27" + 8 → "2034-35". Mirrors assessment-year.ts's AY string
 * format assumptions — see that file's doc comment for why the format
 * matters enough to have its own parser rather than string-slicing at
 * call sites. */
export function addAssessmentYears(assessmentYear: string, years: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(assessmentYear.trim());
  if (!match) {
    throw new Error(`Invalid assessment year format: "${assessmentYear}" (expected e.g. "2026-27")`);
  }
  const endYear = Number(match[1]) + years;
  return `${endYear}-${String((endYear + 1) % 100).padStart(2, "0")}`;
}

/** True when `assessmentYear` still falls within the window a loss
 * incurred in `incurredAssessmentYear` (of the given LossType) remains
 * usable in — inclusive of both ends. */
export function isCarryforwardStillUsable(
  lossType: LossType,
  incurredAssessmentYear: string,
  assessmentYear: string,
): boolean {
  const endYearOf = (ay: string) => Number(/^(\d{4})-/.exec(ay)![1]);
  const incurred = endYearOf(incurredAssessmentYear);
  const asOf = endYearOf(assessmentYear);
  const expiry = incurred + CARRYFORWARD_YEARS[lossType];
  return asOf > incurred && asOf <= expiry;
}

export interface CarriedForwardLoss {
  id: string;
  lossType: LossType;
  remainingAmount: number;
  incurredAssessmentYear: string;
}

export interface CurrentYearIncome {
  speculativeIncome: number;
  nonSpeculativeIncome: number;
  shortTermCapitalGains: number;
  longTermCapitalGains: number;
}

export interface ConsumedCarryforward {
  carryforwardId: string;
  consumedAmount: number;
}

export interface NewCarryforward {
  lossType: LossType;
  amount: number;
}

export interface SetOffResult {
  /** Head-by-head income AFTER same-year and carried-forward set-off —
   * feed this into computeCapitalGainsTax / speculative-and-non-speculative
   * tax logic instead of the raw current-year figures. */
  adjusted: CurrentYearIncome;
  /** `remainingAmount -= consumedAmount` for each — apply as a DB
   * update to the existing TaxLossCarryforward rows. */
  consumedCarryforwards: ConsumedCarryforward[];
  /** New TaxLossCarryforward rows to create for whatever loss wasn't
   * fully absorbed this year. Empty when nothing is left unabsorbed. */
  newCarryforwards: NewCarryforward[];
}

/**
 * Applies same-year cross-head set-off first, then available prior-year
 * carryforward losses (already filtered to non-expired, non-exhausted
 * ones as of `currentAssessmentYear` — see isCarryforwardStillUsable),
 * and returns both the adjusted (post-set-off) income figures and the
 * bookkeeping needed to persist the result: which existing carryforward
 * rows got partially/fully consumed, and what NEW carryforward should
 * be recorded for whatever remains unabsorbed.
 */
export function applySetOffAndCarryforward(
  currentYear: CurrentYearIncome,
  availableCarryforwards: CarriedForwardLoss[],
  currentAssessmentYear: string,
): SetOffResult {
  let speculative = currentYear.speculativeIncome;
  let nonSpeculative = currentYear.nonSpeculativeIncome;
  let stcg = currentYear.shortTermCapitalGains;
  let ltcg = currentYear.longTermCapitalGains;

  // --- Step 1: same-year cross-head set-off ---
  // Non-speculative business loss → speculative business income.
  if (nonSpeculative < 0 && speculative > 0) {
    const applied = Math.min(speculative, -nonSpeculative);
    speculative -= applied;
    nonSpeculative += applied;
  }
  // Short-term capital loss → long-term capital gains.
  if (stcg < 0 && ltcg > 0) {
    const applied = Math.min(ltcg, -stcg);
    ltcg -= applied;
    stcg += applied;
  }

  // --- Step 2: apply available carried-forward losses to whatever's
  // still positive, earliest-expiring vintage first within each
  // compatible type. ---
  const usable = availableCarryforwards
    .filter((c) => c.remainingAmount > 0)
    .filter((c) => isCarryforwardStillUsable(c.lossType, c.incurredAssessmentYear, currentAssessmentYear))
    .slice()
    .sort((a, b) => a.incurredAssessmentYear.localeCompare(b.incurredAssessmentYear));

  const consumedById = new Map<string, number>();
  const consume = (carryforward: CarriedForwardLoss, amount: number): number => {
    if (amount <= 0) return 0;
    const applied = Math.min(carryforward.remainingAmount, amount);
    if (applied > 0) {
      consumedById.set(carryforward.id, (consumedById.get(carryforward.id) ?? 0) + applied);
      carryforward.remainingAmount -= applied;
    }
    return applied;
  };

  for (const cf of usable) {
    if (cf.lossType === "SPECULATIVE" && speculative > 0) {
      speculative -= consume(cf, speculative);
    } else if (cf.lossType === "NON_SPECULATIVE" && (speculative > 0 || nonSpeculative > 0)) {
      // Non-speculative carryforward can hit either business head —
      // apply to speculative first (matching this function's same-year
      // priority above), then whatever's left of it to non-speculative.
      if (speculative > 0) speculative -= consume(cf, speculative);
      if (cf.remainingAmount > 0 && nonSpeculative > 0) nonSpeculative -= consume(cf, nonSpeculative);
    } else if (cf.lossType === "STCL" && (stcg > 0 || ltcg > 0)) {
      if (stcg > 0) stcg -= consume(cf, stcg);
      if (cf.remainingAmount > 0 && ltcg > 0) ltcg -= consume(cf, ltcg);
    } else if (cf.lossType === "LTCL" && ltcg > 0) {
      ltcg -= consume(cf, ltcg);
    }
  }

  // --- Step 3: whatever's still negative becomes a new carryforward
  // for future years. ---
  const newCarryforwards: NewCarryforward[] = [];
  if (speculative < 0) newCarryforwards.push({ lossType: "SPECULATIVE", amount: -speculative });
  if (nonSpeculative < 0) newCarryforwards.push({ lossType: "NON_SPECULATIVE", amount: -nonSpeculative });
  if (stcg < 0) newCarryforwards.push({ lossType: "STCL", amount: -stcg });
  if (ltcg < 0) newCarryforwards.push({ lossType: "LTCL", amount: -ltcg });

  return {
    adjusted: {
      speculativeIncome: speculative,
      nonSpeculativeIncome: nonSpeculative,
      shortTermCapitalGains: stcg,
      longTermCapitalGains: ltcg,
    },
    consumedCarryforwards: Array.from(consumedById.entries()).map(([carryforwardId, consumedAmount]) => ({
      carryforwardId,
      consumedAmount,
    })),
    newCarryforwards,
  };
}
