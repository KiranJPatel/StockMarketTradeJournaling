import { assessmentYearToFinancialYearRange } from "./assessment-year";

describe("assessmentYearToFinancialYearRange", () => {
  it("maps AY 2026-27 to FY 2025-26 (1 Apr 2025 – 31 Mar 2026)", () => {
    const { from, to } = assessmentYearToFinancialYearRange("2026-27");
    expect(from.toISOString()).toBe("2025-04-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2026-03-31T23:59:59.999Z");
  });

  it("maps AY 2025-26 to FY 2024-25", () => {
    const { from, to } = assessmentYearToFinancialYearRange("2025-26");
    expect(from.toISOString()).toBe("2024-04-01T00:00:00.000Z");
    expect(to.toISOString()).toBe("2025-03-31T23:59:59.999Z");
  });

  it("correctly spans a leap-year February within the FY", () => {
    // FY 2023-24 includes Feb 2024, a leap year — March 31 must still
    // land correctly regardless.
    const { to } = assessmentYearToFinancialYearRange("2024-25");
    expect(to.toISOString()).toBe("2024-03-31T23:59:59.999Z");
  });

  it("throws for a malformed assessment year string", () => {
    expect(() => assessmentYearToFinancialYearRange("2026")).toThrow(/Invalid assessment year/);
    expect(() => assessmentYearToFinancialYearRange("26-27")).toThrow(/Invalid assessment year/);
  });
});
