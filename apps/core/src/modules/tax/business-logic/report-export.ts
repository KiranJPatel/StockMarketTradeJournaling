import { TaxReportComputation } from "./tax-computation";

/** Minimal RFC 4180 field escaping — wraps in quotes and doubles any
 * embedded quote whenever the field contains a comma, quote, or newline. */
function csvField(value: string | number): string {
  const str = String(value);
  if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function csvRow(fields: (string | number)[]): string {
  return fields.map(csvField).join(",");
}

export interface TaxReportMeta {
  assessmentYear: string;
  generatedAt: string;
}

/**
 * A summary block followed by the full per-position breakdown — a CA
 * opening this in a spreadsheet gets both the headline numbers and the
 * ability to audit every contributing trade, in one file.
 */
export function renderTaxReportCsv(report: TaxReportComputation, meta: TaxReportMeta): string {
  const lines: string[] = [];

  lines.push(csvRow(["Stock Journal — Tax Report (NOT tax advice — verify with a CA)"]));
  lines.push(csvRow(["Assessment Year", meta.assessmentYear]));
  lines.push(csvRow(["Generated At", meta.generatedAt]));
  lines.push("");
  lines.push(csvRow(["Summary"]));
  lines.push(csvRow(["Speculative Business Income", report.speculativeIncome]));
  lines.push(csvRow(["Non-Speculative Business Income", report.nonSpeculativeIncome]));
  lines.push(csvRow(["Short-Term Capital Gains", report.shortTermCapitalGains]));
  lines.push(csvRow(["Long-Term Capital Gains", report.longTermCapitalGains]));
  lines.push(csvRow(["F&O Turnover", report.fnoTurnover]));
  lines.push(csvRow(["Tax Audit Applicable (turnover threshold only)", report.auditApplicable ? "YES" : "NO"]));
  lines.push(csvRow(["Estimated STCG Tax", report.estimatedStcgTax]));
  lines.push(csvRow(["Estimated LTCG Tax", report.estimatedLtcgTax]));

  if (report.afterSetOff) {
    lines.push("");
    lines.push(csvRow(["Loss Set-Off & Carryforward (Sections 70–74 — NOT tax advice)"]));
    lines.push(csvRow(["Speculative Business Income (after set-off)", report.afterSetOff.speculativeIncome]));
    lines.push(csvRow(["Non-Speculative Business Income (after set-off)", report.afterSetOff.nonSpeculativeIncome]));
    lines.push(csvRow(["Short-Term Capital Gains (after set-off)", report.afterSetOff.shortTermCapitalGains]));
    lines.push(csvRow(["Long-Term Capital Gains (after set-off)", report.afterSetOff.longTermCapitalGains]));
    lines.push(csvRow(["Estimated STCG Tax (after set-off)", report.afterSetOff.estimatedStcgTax]));
    lines.push(csvRow(["Estimated LTCG Tax (after set-off)", report.afterSetOff.estimatedLtcgTax]));

    if (report.lossSetOff && report.lossSetOff.consumedCarryforwards.length > 0) {
      lines.push("");
      lines.push(csvRow(["Prior-Year Losses Applied This Year"]));
      lines.push(csvRow(["Loss Type", "Incurred Assessment Year", "Amount Applied"]));
      for (const c of report.lossSetOff.consumedCarryforwards) {
        lines.push(csvRow([c.lossType, c.incurredAssessmentYear, c.consumedAmount]));
      }
    }

    if (report.lossSetOff && report.lossSetOff.newCarryforwards.length > 0) {
      lines.push("");
      lines.push(csvRow(["New Losses Carried Forward To Future Years"]));
      lines.push(csvRow(["Loss Type", "Amount"]));
      for (const nc of report.lossSetOff.newCarryforwards) {
        lines.push(csvRow([nc.lossType, nc.amount]));
      }
    }
  }

  lines.push("");
  lines.push(csvRow(["Position Breakdown"]));
  lines.push(csvRow(["Symbol", "Segment", "Income Head", "Entry Date", "Exit Date", "P&L", "Turnover Contribution"]));
  for (const row of report.breakdown) {
    lines.push(
      csvRow([row.symbol, row.segment, row.incomeHead, row.entryDate, row.exitDate, row.pnl, row.turnoverContribution]),
    );
  }

  return lines.join("\r\n");
}
