import { renderTaxReportPdf } from "./report-pdf";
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

const meta = { assessmentYear: "2026-27", generatedAt: "2026-07-01T00:00:00.000Z" };

/**
 * Reconstructs the drawn text from pdfkit's own (uncompressed —
 * see report-pdf.ts) content stream, rather than reaching for a general
 * PDF-parsing library. This is deliberately narrow: it only needs to
 * work for what THIS renderer produces, not arbitrary PDFs, and doing it
 * this way sidesteps pdf-parse's pdfjs-dist dependency needing
 * `--experimental-vm-modules` under ts-jest's CommonJS transform — not
 * worth fighting for a document we fully control the generation of.
 *
 * pdfkit encodes drawn text as HEX STRINGS (`<48656c6c6f>`), not literal
 * parenthesized PDF strings, inside a `TJ` array that also carries
 * numeric kerning adjustments between runs — so a single word like
 * "INFY" typically comes out as several separate hex-string runs
 * (`<49> -30 <4e465921>` etc.), which this concatenates directly (no
 * space) within one `[...] TJ` array, while separate `Tj`/`TJ` operator
 * calls get a space between them.
 */
function extractPdfKitText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const runs: string[] = [];

  const tjArrayRegex = /\[((?:\s*(?:<[0-9A-Fa-f]+>|-?\d+(?:\.\d+)?))+)\s*\]\s*TJ/g;
  let match: RegExpExecArray | null;
  while ((match = tjArrayRegex.exec(raw)) !== null) {
    const hexPartRegex = /<([0-9A-Fa-f]+)>/g;
    let partMatch: RegExpExecArray | null;
    let word = "";
    while ((partMatch = hexPartRegex.exec(match[1])) !== null) {
      word += decodeHexString(partMatch[1]);
    }
    runs.push(word);
  }

  const simpleTjRegex = /<([0-9A-Fa-f]+)>\s*Tj/g;
  while ((match = simpleTjRegex.exec(raw)) !== null) {
    runs.push(decodeHexString(match[1]));
  }

  return runs.join(" ");
}

function decodeHexString(hex: string): string {
  return Buffer.from(hex, "hex").toString("latin1");
}

describe("renderTaxReportPdf", () => {
  it("produces a well-formed PDF (correct magic bytes and trailer)", async () => {
    const buffer = await renderTaxReportPdf(makeReport(), meta);
    expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(buffer.subarray(-6).toString("latin1").trim()).toBe("%%EOF");
  });

  it("includes the NOT-tax-advice disclaimer as actual rendered text", async () => {
    const buffer = await renderTaxReportPdf(makeReport(), meta);
    const text = extractPdfKitText(buffer);
    expect(text).toContain("NOT tax advice");
  });

  it("includes the assessment year and the Summary heading as rendered text", async () => {
    const buffer = await renderTaxReportPdf(makeReport(), meta);
    const text = extractPdfKitText(buffer);
    expect(text).toContain("2026-27");
    expect(text).toContain("Summary");
  });

  it("includes each breakdown row's symbol as rendered text", async () => {
    const report = makeReport({
      breakdown: [
        { symbol: "INFY", segment: "EQUITY_DELIVERY", incomeHead: "SHORT_TERM_CAPITAL_GAINS", entryDate: "2026-01-01T00:00:00.000Z", exitDate: "2026-02-01T00:00:00.000Z", pnl: 100, turnoverContribution: 0 },
        { symbol: "TCS", segment: "EQUITY_INTRADAY", incomeHead: "SPECULATIVE_BUSINESS", entryDate: "2026-01-02T00:00:00.000Z", exitDate: "2026-01-02T00:00:00.000Z", pnl: 200, turnoverContribution: 0 },
      ],
    });
    const buffer = await renderTaxReportPdf(report, meta);
    const text = extractPdfKitText(buffer);
    expect(text).toContain("INFY");
    expect(text).toContain("TCS");
  });

  it("includes the correct summary figures as rendered text", async () => {
    const buffer = await renderTaxReportPdf(makeReport({ shortTermCapitalGains: 424242 }), meta);
    const text = extractPdfKitText(buffer);
    expect(text).toContain("4,24,242"); // en-IN locale grouping
  });
});
