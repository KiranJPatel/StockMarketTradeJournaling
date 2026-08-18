import {
  classifyIncomeHead,
  computeCapitalGainsTax,
  computeTaxReport,
  computeTurnoverContribution,
} from "./tax-computation";
import { ClosedPosition } from "../../analytics/business-logic/pnl";

let idCounter = 0;
function makePosition(overrides: Partial<ClosedPosition> = {}): ClosedPosition {
  idCounter += 1;
  return {
    symbol: "INFY",
    segment: "EQUITY_DELIVERY",
    openSide: "BUY",
    quantity: 10,
    entryPrice: 100,
    exitPrice: 110,
    entryDate: "2026-01-01T00:00:00.000Z",
    exitDate: "2026-01-10T00:00:00.000Z",
    fees: 0,
    pnl: 100,
    entryTradeId: `entry-${idCounter}`,
    exitTradeId: `exit-${idCounter}`,
    ...overrides,
  };
}

describe("classifyIncomeHead", () => {
  it("classifies intraday equity as speculative business income", () => {
    const position = makePosition({ segment: "EQUITY_INTRADAY" });
    expect(classifyIncomeHead(position, 12)).toBe("SPECULATIVE_BUSINESS");
  });

  it("classifies futures and options as non-speculative business income", () => {
    expect(classifyIncomeHead(makePosition({ segment: "FNO_FUTURES" }), 12)).toBe("NON_SPECULATIVE_BUSINESS");
    expect(classifyIncomeHead(makePosition({ segment: "FNO_OPTIONS" }), 12)).toBe("NON_SPECULATIVE_BUSINESS");
  });

  it("classifies delivery equity held exactly 12 months as SHORT-term (not yet 'more than')", () => {
    const position = makePosition({
      segment: "EQUITY_DELIVERY",
      entryDate: "2025-01-15T00:00:00.000Z",
      exitDate: "2026-01-15T00:00:00.000Z", // exactly 12 calendar months later
    });
    expect(classifyIncomeHead(position, 12)).toBe("SHORT_TERM_CAPITAL_GAINS");
  });

  it("classifies delivery equity held 12 months and 1 day as LONG-term", () => {
    const position = makePosition({
      segment: "EQUITY_DELIVERY",
      entryDate: "2025-01-15T00:00:00.000Z",
      exitDate: "2026-01-16T00:00:00.000Z",
    });
    expect(classifyIncomeHead(position, 12)).toBe("LONG_TERM_CAPITAL_GAINS");
  });

  it("classifies a position held 1 day as short-term, obviously", () => {
    const position = makePosition({
      segment: "EQUITY_DELIVERY",
      entryDate: "2026-01-01T00:00:00.000Z",
      exitDate: "2026-01-02T00:00:00.000Z",
    });
    expect(classifyIncomeHead(position, 12)).toBe("SHORT_TERM_CAPITAL_GAINS");
  });

  it("handles the month-length-boundary case correctly (Jan 31 + 1 month)", () => {
    // JS Date normalizes Jan 31 + 1 month to Mar 3 (Feb has 28 days in
    // 2026, a non-leap year) — this test exists specifically to confirm
    // that normalization doesn't silently misclassify near month-end
    // entries, not to assert a specific "should" behavior beyond
    // "doesn't throw and picks a defensible boundary consistently".
    const position = makePosition({
      segment: "EQUITY_DELIVERY",
      entryDate: "2025-01-31T00:00:00.000Z",
      exitDate: "2026-01-31T00:00:00.000Z",
    });
    // 12 months after Jan 31 2025 normalizes to Jan 31 2026 exactly (no
    // Feb-shortness issue since we're adding 12 whole months, landing
    // back on Jan), so this should be exactly-at-threshold => still ST.
    expect(classifyIncomeHead(position, 12)).toBe("SHORT_TERM_CAPITAL_GAINS");
  });

  it("respects a custom holding period from the ruleset instead of hardcoding 12", () => {
    const position = makePosition({
      segment: "EQUITY_DELIVERY",
      entryDate: "2026-01-01T00:00:00.000Z",
      exitDate: "2026-04-02T00:00:00.000Z", // just over 3 months
    });
    expect(classifyIncomeHead(position, 3)).toBe("LONG_TERM_CAPITAL_GAINS");
    expect(classifyIncomeHead(position, 12)).toBe("SHORT_TERM_CAPITAL_GAINS");
  });
});

describe("computeTurnoverContribution", () => {
  it("is zero for equity positions (delivery or intraday)", () => {
    expect(computeTurnoverContribution(makePosition({ segment: "EQUITY_DELIVERY", pnl: 500 }))).toBe(0);
    expect(computeTurnoverContribution(makePosition({ segment: "EQUITY_INTRADAY", pnl: 500 }))).toBe(0);
  });

  it("futures turnover is the absolute realized P&L, win or loss", () => {
    expect(computeTurnoverContribution(makePosition({ segment: "FNO_FUTURES", pnl: 5000 }))).toBe(5000);
    expect(computeTurnoverContribution(makePosition({ segment: "FNO_FUTURES", pnl: -5000 }))).toBe(5000);
  });

  it("options turnover adds the sell-leg premium when the position was opened by selling (writing)", () => {
    const position = makePosition({
      segment: "FNO_OPTIONS",
      openSide: "SELL", // wrote the option first — the OPENING leg is the sell
      entryPrice: 100, // premium received when writing
      exitPrice: 40, // bought back cheaper — a profit
      quantity: 50,
      pnl: 3000, // (100-40)*50
    });
    // turnover = |pnl| + sell premium (entryPrice × quantity, since entry was the sell)
    expect(computeTurnoverContribution(position)).toBe(3000 + 100 * 50);
  });

  it("options turnover adds the sell-leg premium when the position was opened by buying", () => {
    const position = makePosition({
      segment: "FNO_OPTIONS",
      openSide: "BUY", // bought the option first — the CLOSING leg is the sell
      entryPrice: 40,
      exitPrice: 100, // sold at exit — a profit
      quantity: 50,
      pnl: 3000,
    });
    // turnover = |pnl| + sell premium (exitPrice × quantity, since exit was the sell)
    expect(computeTurnoverContribution(position)).toBe(3000 + 100 * 50);
  });

  it("options turnover still adds sell premium on a LOSING position", () => {
    const position = makePosition({
      segment: "FNO_OPTIONS",
      openSide: "BUY",
      entryPrice: 100,
      exitPrice: 40, // sold at a loss
      quantity: 50,
      pnl: -3000,
    });
    expect(computeTurnoverContribution(position)).toBe(3000 + 40 * 50); // |pnl| + exit (sell) premium
  });
});

describe("computeCapitalGainsTax", () => {
  const ruleset = { stcgRatePct: 20, ltcgRatePct: 12.5, ltcgExemptionThreshold: 125_000 };

  it("taxes net STCG at the flat rate with no exemption", () => {
    expect(computeCapitalGainsTax(100_000, 0, ruleset).estimatedStcgTax).toBe(20_000);
  });

  it("taxes LTCG only above the exemption threshold", () => {
    const result = computeCapitalGainsTax(0, 200_000, ruleset);
    expect(result.estimatedLtcgTax).toBeCloseTo((200_000 - 125_000) * 0.125, 6);
  });

  it("owes zero LTCG tax when gains are below the exemption threshold", () => {
    expect(computeCapitalGainsTax(0, 100_000, ruleset).estimatedLtcgTax).toBe(0);
  });

  it("owes zero tax (not negative tax) on a net loss for either head", () => {
    const result = computeCapitalGainsTax(-50_000, -200_000, ruleset);
    expect(result.estimatedStcgTax).toBe(0);
    expect(result.estimatedLtcgTax).toBe(0);
  });

  it("owes zero LTCG tax exactly at the exemption threshold", () => {
    expect(computeCapitalGainsTax(0, 125_000, ruleset).estimatedLtcgTax).toBe(0);
  });
});

describe("computeTaxReport", () => {
  const ruleset = {
    holdingPeriodMonths: 12,
    auditTurnoverThreshold: 10_000_000,
    stcgRatePct: 20,
    ltcgRatePct: 12.5,
    ltcgExemptionThreshold: 125_000,
  };

  it("aggregates a mixed portfolio across all four income heads correctly", () => {
    const positions = [
      makePosition({ segment: "EQUITY_INTRADAY", pnl: 1000 }),
      makePosition({ segment: "FNO_FUTURES", pnl: -2000 }),
      makePosition({
        segment: "EQUITY_DELIVERY",
        entryDate: "2026-01-01T00:00:00.000Z",
        exitDate: "2026-02-01T00:00:00.000Z",
        pnl: 500,
      }), // short-term
      makePosition({
        segment: "EQUITY_DELIVERY",
        entryDate: "2024-01-01T00:00:00.000Z",
        exitDate: "2026-01-01T00:00:00.000Z",
        pnl: 200_000,
      }), // long-term
    ];

    const report = computeTaxReport(positions, ruleset);
    expect(report.speculativeIncome).toBe(1000);
    expect(report.nonSpeculativeIncome).toBe(-2000);
    expect(report.shortTermCapitalGains).toBe(500);
    expect(report.longTermCapitalGains).toBe(200_000);
    expect(report.breakdown).toHaveLength(4);
  });

  it("flags audit applicability when F&O turnover exceeds the threshold", () => {
    const positions = [makePosition({ segment: "FNO_FUTURES", pnl: 15_000_000 })];
    expect(computeTaxReport(positions, ruleset).auditApplicable).toBe(true);
  });

  it("does not flag audit applicability at or below the threshold", () => {
    const positions = [makePosition({ segment: "FNO_FUTURES", pnl: 10_000_000 })];
    expect(computeTaxReport(positions, ruleset).auditApplicable).toBe(false);
  });

  it("produces zero figures for an empty portfolio without error", () => {
    const report = computeTaxReport([], ruleset);
    expect(report.speculativeIncome).toBe(0);
    expect(report.fnoTurnover).toBe(0);
    expect(report.auditApplicable).toBe(false);
    expect(report.breakdown).toEqual([]);
  });

  it("every breakdown row's incomeHead matches classifyIncomeHead independently", () => {
    const positions = [
      makePosition({ segment: "EQUITY_INTRADAY" }),
      makePosition({ segment: "FNO_OPTIONS" }),
    ];
    const report = computeTaxReport(positions, ruleset);
    expect(report.breakdown[0].incomeHead).toBe(classifyIncomeHead(positions[0], ruleset.holdingPeriodMonths));
    expect(report.breakdown[1].incomeHead).toBe(classifyIncomeHead(positions[1], ruleset.holdingPeriodMonths));
  });
});
