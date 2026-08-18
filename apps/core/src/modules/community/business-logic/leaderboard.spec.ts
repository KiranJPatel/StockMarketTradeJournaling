import { buildLeaderboard, computeRiskAdjustedScore, LeaderboardCandidate, MIN_COHORT_SIZE } from "./leaderboard";

describe("computeRiskAdjustedScore", () => {
  it("returns 0 for fewer than 2 data points", () => {
    expect(computeRiskAdjustedScore([])).toBe(0);
    expect(computeRiskAdjustedScore([100])).toBe(0);
  });

  it("returns 0 for zero-variance returns rather than Infinity", () => {
    expect(computeRiskAdjustedScore([100, 100, 100])).toBe(0);
    expect(computeRiskAdjustedScore([0, 0, 0])).toBe(0);
  });

  it("computes mean/stdDev for a simple two-point series", () => {
    // returns [100, 200]: mean=150, variance=((100-150)^2+(200-150)^2)/2=2500, stdDev=50
    expect(computeRiskAdjustedScore([100, 200])).toBeCloseTo(150 / 50, 6);
  });

  it("penalizes volatility: a steadier trader scores higher than a volatile one with the same average", () => {
    const steady: number[] = [95, 105, 98, 102, 100]; // average 100, small variance
    const volatile: number[] = [500, -300, 400, -200, 100]; // average 100, much more volatile
    expect(computeRiskAdjustedScore(steady)).toBeGreaterThan(computeRiskAdjustedScore(volatile));
  });

  it("ranks a modest-but-steady trader above a big-but-erratic one when raw totals would say the opposite", () => {
    const modestSteady = [50, 55, 45, 52, 48]; // average ~50, low variance
    const bigErratic = [500, -400, 600, -450, 300]; // average ~110, huge variance
    // Raw average clearly favors bigErratic; risk-adjusted should not.
    expect(computeRiskAdjustedScore(modestSteady)).toBeGreaterThan(computeRiskAdjustedScore(bigErratic));
  });

  it("returns a negative score for a losing trader", () => {
    expect(computeRiskAdjustedScore([-100, -50, -80])).toBeLessThan(0);
  });
});

function makeCandidate(handle: string, dailyReturns: number[]): LeaderboardCandidate {
  return { userId: handle, handle, dailyReturns };
}

describe("buildLeaderboard — k-anonymity floor", () => {
  it("returns an empty leaderboard when the cohort is below MIN_COHORT_SIZE", () => {
    const candidates = Array.from({ length: MIN_COHORT_SIZE - 1 }, (_, i) =>
      makeCandidate(`user${i}`, [100, 200, 150]),
    );
    expect(buildLeaderboard(candidates)).toEqual([]);
  });

  it("publishes a leaderboard once the cohort meets MIN_COHORT_SIZE exactly", () => {
    const candidates = Array.from({ length: MIN_COHORT_SIZE }, (_, i) =>
      makeCandidate(`user${i}`, [100, 200, 150]),
    );
    expect(buildLeaderboard(candidates)).not.toEqual([]);
    expect(buildLeaderboard(candidates)).toHaveLength(MIN_COHORT_SIZE);
  });

  it("respects a custom minCohortSize override", () => {
    const candidates = [makeCandidate("a", [100, 200]), makeCandidate("b", [50, 60])];
    expect(buildLeaderboard(candidates, 3)).toEqual([]);
    expect(buildLeaderboard(candidates, 2)).toHaveLength(2);
  });

  it("returns nothing at all for a single-user 'cohort' regardless of how good their numbers are", () => {
    const candidates = [makeCandidate("legend", [1000, 2000, 1500])];
    expect(buildLeaderboard(candidates)).toEqual([]);
  });
});

describe("buildLeaderboard — ranking", () => {
  it("ranks candidates by risk-adjusted score descending, 1-indexed", () => {
    const candidates = [
      makeCandidate("volatile", [500, -400, 600, -450, 300]),
      makeCandidate("steady", [50, 55, 45, 52, 48]),
      makeCandidate("mediocre", [10, 12, 8, 11, 9]),
      makeCandidate("loser", [-50, -60, -40, -55, -45]),
      makeCandidate("flat", [0, 0, 0, 0, 0]),
    ];
    const leaderboard = buildLeaderboard(candidates);

    expect(leaderboard).toHaveLength(5);
    expect(leaderboard[0].rank).toBe(1);
    expect(leaderboard[4].rank).toBe(5);
    // steady should outrank volatile despite volatile's larger raw total
    const steadyRank = leaderboard.find((e) => e.handle === "steady")!.rank;
    const volatileRank = leaderboard.find((e) => e.handle === "volatile")!.rank;
    expect(steadyRank).toBeLessThan(volatileRank);
  });

  it("includes each candidate's total return alongside the risk-adjusted score", () => {
    const candidates = Array.from({ length: MIN_COHORT_SIZE }, (_, i) =>
      makeCandidate(`user${i}`, [10, 20, 30]),
    );
    const leaderboard = buildLeaderboard(candidates);
    expect(leaderboard[0].totalReturn).toBe(60);
  });
});
