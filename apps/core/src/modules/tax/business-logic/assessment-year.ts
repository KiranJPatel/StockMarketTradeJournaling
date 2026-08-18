/**
 * Indian Assessment Year (AY) "2026-27" assesses income earned in the
 * Financial Year (FY) that ended just before it — FY 2025-26, running
 * 1 April 2025 through 31 March 2026. The AY string is always
 * "(FY-end-year)-(FY-end-year+1 mod 100)", so the FY START year is
 * (first four digits of AY) − 1. Getting this off by one silently shifts
 * an entire report by a year — worth its own tiny pure function and
 * tests rather than inlining the arithmetic at the call site.
 */
export function assessmentYearToFinancialYearRange(assessmentYear: string): { from: Date; to: Date } {
  const match = /^(\d{4})-(\d{2})$/.exec(assessmentYear.trim());
  if (!match) {
    throw new Error(`Invalid assessment year format: "${assessmentYear}" (expected e.g. "2026-27")`);
  }
  const ayEndYear = Number(match[1]);
  const fyStartYear = ayEndYear - 1;

  const from = new Date(Date.UTC(fyStartYear, 3, 1)); // April 1 (month index 3)
  const to = new Date(Date.UTC(fyStartYear + 1, 2, 31, 23, 59, 59, 999)); // March 31, end of day

  return { from, to };
}
