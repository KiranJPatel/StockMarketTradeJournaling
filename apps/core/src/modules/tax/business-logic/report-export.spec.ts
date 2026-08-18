import { renderTaxReportCsv } from "./report-export";
import { TaxReportComputation } from "./tax-computation";

function makeReport(overrides: Partial<TaxReportComputation> = {}): TaxReportComputation {
  return {
    speculativeIncome: 1000,
    nonSpeculativeIncome: -500,
    shortTermCapitalGains: 2000,
    longTermCapitalGains: 300000,
    fnoTurnover: 50000,
    auditApplicable: false,
    estimatedStcgTax: 400,
    estimatedLtcgTax: 21875,
    breakdown: [
      {
        symbol: "INFY",
        segment: "EQUITY_DELIVERY",
        incomeHead: "SHORT_TERM_CAPITAL_GAINS",
        entryDate: "2026-01-01T00:00:00.000Z",
        exitDate: "2026-02-01T00:00:00.000Z",
        pnl: 2000,
        turnoverContribution: 0,
      },
    ],
    ...overrides,
  };
}

describe("renderTaxReportCsv", () => {
  it("includes the NOT-tax-advice disclaimer", () => {
    const csv = renderTaxReportCsv(makeReport(), { assessmentYear: "2026-27", generatedAt: "2026-07-01T00:00:00.000Z" });
    expect(csv).toContain("NOT tax advice");
  });

  it("includes every summary figure", () => {
    const csv = renderTaxReportCsv(makeReport(), { assessmentYear: "2026-27", generatedAt: "2026-07-01T00:00:00.000Z" });
    expect(csv).toContain("1000");
    expect(csv).toContain("-500");
    expect(csv).toContain("300000");
  });

  it("includes one row per breakdown position", () => {
    const report = makeReport({
      breakdown: [
        { symbol: "INFY", segment: "EQUITY_DELIVERY", incomeHead: "SHORT_TERM_CAPITAL_GAINS", entryDate: "a", exitDate: "b", pnl: 100, turnoverContribution: 0 },
        { symbol: "TCS", segment: "EQUITY_INTRADAY", incomeHead: "SPECULATIVE_BUSINESS", entryDate: "c", exitDate: "d", pnl: 200, turnoverContribution: 0 },
      ],
    });
    const csv = renderTaxReportCsv(report, { assessmentYear: "2026-27", generatedAt: "x" });
    expect(csv).toContain("INFY");
    expect(csv).toContain("TCS");
  });

  it("escapes fields containing commas per RFC 4180", () => {
    const report = makeReport({
      breakdown: [
        { symbol: 'WEIRD,SYMBOL', segment: "EQUITY_DELIVERY", incomeHead: "SHORT_TERM_CAPITAL_GAINS", entryDate: "a", exitDate: "b", pnl: 1, turnoverContribution: 0 },
      ],
    });
    const csv = renderTaxReportCsv(report, { assessmentYear: "2026-27", generatedAt: "x" });
    expect(csv).toContain('"WEIRD,SYMBOL"');
  });

  it("escapes embedded quotes by doubling them", () => {
    const csv = renderTaxReportCsv(makeReport(), { assessmentYear: '2026"-27', generatedAt: "x" });
    expect(csv).toContain('"2026""-27"');
  });

  it("produces valid CSV with CRLF line endings", () => {
    const csv = renderTaxReportCsv(makeReport(), { assessmentYear: "2026-27", generatedAt: "x" });
    expect(csv).toContain("\r\n");
  });

  it("omits the loss set-off section entirely when afterSetOff is absent — no carryforward activity to report", () => {
    const csv = renderTaxReportCsv(makeReport(), { assessmentYear: "2026-27", generatedAt: "x" });
    expect(csv).not.toContain("Loss Set-Off");
  });

  it("includes the loss set-off section, applied-carryforward rows, and new-carryforward rows when present", () => {
    const report = makeReport({
      afterSetOff: {
        speculativeIncome: 1000,
        nonSpeculativeIncome: -500,
        shortTermCapitalGains: 500,
        longTermCapitalGains: 300000,
        estimatedStcgTax: 100,
        estimatedLtcgTax: 21875,
      },
      lossSetOff: {
        consumedCarryforwards: [
          { carryforwardId: "cf-1", lossType: "STCL", incurredAssessmentYear: "2024-25", consumedAmount: 1500 },
        ],
        newCarryforwards: [{ lossType: "NON_SPECULATIVE", amount: 500 }],
      },
    });

    const csv = renderTaxReportCsv(report, { assessmentYear: "2026-27", generatedAt: "x" });

    expect(csv).toContain("Loss Set-Off & Carryforward");
    expect(csv).toContain("Prior-Year Losses Applied This Year");
    expect(csv).toContain("2024-25");
    expect(csv).toContain("New Losses Carried Forward To Future Years");
    expect(csv).toContain("NON_SPECULATIVE");
  });

  it("shows the after-set-off summary even when nothing was actually consumed or newly carried forward — pure same-year netting still gets surfaced", () => {
    const report = makeReport({
      afterSetOff: {
        speculativeIncome: 1000,
        nonSpeculativeIncome: -500,
        shortTermCapitalGains: 0,
        longTermCapitalGains: 300000,
        estimatedStcgTax: 0,
        estimatedLtcgTax: 21875,
      },
      lossSetOff: { consumedCarryforwards: [], newCarryforwards: [] },
    });

    const csv = renderTaxReportCsv(report, { assessmentYear: "2026-27", generatedAt: "x" });

    expect(csv).toContain("Loss Set-Off & Carryforward");
    expect(csv).not.toContain("Prior-Year Losses Applied This Year");
    expect(csv).not.toContain("New Losses Carried Forward To Future Years");
  });
});
