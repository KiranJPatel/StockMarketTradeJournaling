import PDFDocument from "pdfkit";
import { TaxReportComputation } from "./tax-computation";
import { TaxReportMeta } from "./report-export";

/** Builds the PDF into an in-memory buffer via pdfkit's stream API —
 * collects chunks and resolves once the document is finalized. Not a
 * pure function (pdfkit is inherently an imperative document-builder),
 * but isolated to exactly this one responsibility and easy to test by
 * checking the resulting buffer is a well-formed PDF containing the
 * expected text (see report-pdf.spec.ts). */
export function renderTaxReportPdf(report: TaxReportComputation, meta: TaxReportMeta): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // compress: false is deliberate — pdfkit flate-compresses content
    // streams by default, which would make it impossible for
    // report-pdf.spec.ts to verify actual rendered text by searching the
    // buffer (compressed binary vs. readable PDF text-drawing
    // operators). The size cost for a text-only report is negligible.
    const doc = new PDFDocument({ margin: 50, size: "A4", compress: false });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(18).text("Stock Journal — Tax Report", { align: "left" });
    doc.moveDown(0.3);
    doc
      .fontSize(9)
      .fillColor("#a33b3b")
      .text(
        "This is NOT tax advice. Figures are computed from a specific, simplified interpretation " +
          "of Indian tax rules and have not been reviewed by a chartered accountant. Verify every " +
          "number against current-year rules before filing.",
        { align: "left" },
      );
    doc.fillColor("#000000");
    doc.moveDown(1);

    doc.fontSize(11);
    doc.text(`Assessment Year: ${meta.assessmentYear}`);
    doc.text(`Generated: ${meta.generatedAt}`);
    doc.moveDown(1);

    doc.fontSize(13).text("Summary", { underline: true });
    doc.moveDown(0.5);
    doc.fontSize(10);
    const summaryRows: [string, string][] = [
      ["Speculative Business Income", formatInr(report.speculativeIncome)],
      ["Non-Speculative Business Income", formatInr(report.nonSpeculativeIncome)],
      ["Short-Term Capital Gains", formatInr(report.shortTermCapitalGains)],
      ["Long-Term Capital Gains", formatInr(report.longTermCapitalGains)],
      ["F&O Turnover", formatInr(report.fnoTurnover)],
      ["Tax Audit Applicable (turnover threshold only)", report.auditApplicable ? "YES" : "NO"],
      ["Estimated STCG Tax", formatInr(report.estimatedStcgTax)],
      ["Estimated LTCG Tax", formatInr(report.estimatedLtcgTax)],
    ];
    for (const [label, value] of summaryRows) {
      doc.text(`${label}: ${value}`);
    }
    doc.moveDown(1);

    doc.fontSize(13).text("Position Breakdown", { underline: true });
    doc.moveDown(0.5);
    doc.fontSize(8);
    for (const row of report.breakdown) {
      doc.text(
        `${row.symbol} | ${row.segment} | ${row.incomeHead} | ` +
          `${row.entryDate.slice(0, 10)} → ${row.exitDate.slice(0, 10)} | ` +
          `P&L ${formatInr(row.pnl)} | Turnover ${formatInr(row.turnoverContribution)}`,
      );
    }

    doc.end();
  });
}

function formatInr(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}Rs ${Math.abs(value).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}
