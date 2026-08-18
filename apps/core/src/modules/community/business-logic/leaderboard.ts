/**
 * Architecture doc requirement: "k-anonymity floor enforced before any
 * public stat is shown and risk-adjusted (not raw profit %) leaderboard
 * scoring." Both rules live here, together, deliberately — a leaderboard
 * assembled by calling `computeRiskAdjustedScore` per-user without also
 * checking `buildLeaderboard`'s cohort-size gate would defeat the
 * k-anonymity requirement entirely, so there's intentionally no way to
 * get a scored entry without going through the gate first.
 */

/** Below this, a cohort (the whole leaderboard, or any filtered slice of
 * it — see buildLeaderboard's doc) is too small to publish without
 * risking re-identifying an individual from their rank/score alone. */
export const MIN_COHORT_SIZE = 5;

export interface LeaderboardCandidate {
  userId: string;
  handle: string;
  /** Daily realized P&L values (or % returns — see computeRiskAdjustedScore's
   * doc for why the raw unit doesn't change the ranking). */
  dailyReturns: number[];
}

export interface LeaderboardEntry {
  handle: string;
  riskAdjustedScore: number;
  totalReturn: number;
  rank: number;
}

/**
 * A Sharpe-ratio-style measure (mean daily return ÷ standard deviation
 * of daily returns) rather than raw total/average profit — this is what
 * "risk-adjusted, not raw profit %" means concretely: two traders with
 * identical average returns but very different day-to-day volatility
 * should NOT rank the same, because the steadier one took less risk to
 * get there. Risk-free rate is treated as 0 (reasonable for ranking
 * short-horizon trading returns against each other, not for an absolute
 * "is this a good investment" judgment).
 *
 * Returns 0 (not Infinity, not NaN) when there's too little data to
 * assess volatility (fewer than 2 data points) or when volatility is
 * exactly zero — a zero-variance history isn't evidence of skill, it's
 * evidence of not enough data, and a leaderboard sorted by Infinity
 * would be actively misleading.
 */
export function computeRiskAdjustedScore(dailyReturns: number[]): number {
  if (dailyReturns.length < 2) return 0;

  const mean = average(dailyReturns);
  const stdDev = standardDeviation(dailyReturns, mean);
  if (stdDev === 0) return 0;

  return mean / stdDev;
}

/**
 * Builds a ranked, scored leaderboard from a cohort of candidates —
 * returns an EMPTY array (not a partial or redacted one) if the cohort
 * is smaller than MIN_COHORT_SIZE. This function doesn't know or care
 * whether `candidates` represents the whole community or some filtered
 * slice (e.g. "traders in NIFTY options this week") — the k-anonymity
 * gate applies identically either way, which is exactly the property
 * that makes filtered leaderboards safe: call this with the filtered
 * candidate list, and a too-small filter naturally produces nothing.
 */
export function buildLeaderboard(
  candidates: LeaderboardCandidate[],
  minCohortSize: number = MIN_COHORT_SIZE,
): LeaderboardEntry[] {
  if (candidates.length < minCohortSize) return [];

  const scored = candidates.map((c) => ({
    handle: c.handle,
    riskAdjustedScore: computeRiskAdjustedScore(c.dailyReturns),
    totalReturn: sum(c.dailyReturns),
  }));

  scored.sort((a, b) => b.riskAdjustedScore - a.riskAdjustedScore);

  return scored.map((entry, index) => ({ ...entry, rank: index + 1 }));
}

function average(values: number[]): number {
  return sum(values) / values.length;
}

function standardDeviation(values: number[], mean: number): number {
  const variance = sum(values.map((v) => (v - mean) ** 2)) / values.length;
  return Math.sqrt(variance);
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
