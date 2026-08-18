import { parse } from "csv-parse/sync";
import {
  CreateTradeInput,
  CsvColumnMapping,
  CsvImportPreview,
  CsvImportPreviewRow,
  TradeSegment,
  TradeSide,
} from "@stock-journal/shared";

const VALID_SEGMENTS: readonly TradeSegment[] = [
  "EQUITY_DELIVERY",
  "EQUITY_INTRADAY",
  "FNO_FUTURES",
  "FNO_OPTIONS",
];

const SEGMENT_ALIASES: Record<string, TradeSegment> = {
  DELIVERY: "EQUITY_DELIVERY",
  CNC: "EQUITY_DELIVERY", // common NSE broker terminology
  EQUITY: "EQUITY_DELIVERY",
  INTRADAY: "EQUITY_INTRADAY",
  MIS: "EQUITY_INTRADAY",
  FUTURES: "FNO_FUTURES",
  FUT: "FNO_FUTURES",
  OPTIONS: "FNO_OPTIONS",
  OPT: "FNO_OPTIONS",
};

const SIDE_ALIASES: Record<string, TradeSide> = {
  BUY: "BUY",
  B: "BUY",
  LONG: "BUY",
  SELL: "SELL",
  S: "SELL",
  SHORT: "SELL",
};

export function parseCsvText(csvText: string): Record<string, string>[] {
  return parse(csvText, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
  }) as Record<string, string>[];
}

export function normalizeSegment(raw: string): TradeSegment | null {
  const key = raw.trim().toUpperCase().replace(/\s+/g, "_");
  if ((VALID_SEGMENTS as string[]).includes(key)) return key as TradeSegment;
  return SEGMENT_ALIASES[key] ?? null;
}

export function normalizeSide(raw: string): TradeSide | null {
  return SIDE_ALIASES[raw.trim().toUpperCase()] ?? null;
}

/** Accepts ISO 8601 and the two date formats most Indian broker exports
 * use (DD-MM-YYYY, DD/MM/YYYY), optionally with a trailing time. Anything
 * else is rejected rather than guessed at — a wrong guess here silently
 * corrupts a trade's date, which is worse than failing the row. */
export function normalizeTradedAt(raw: string): Date | null {
  const trimmed = raw.trim();

  const isoAttempt = new Date(trimmed);
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed) && !Number.isNaN(isoAttempt.getTime())) {
    return isoAttempt;
  }

  const dmyMatch = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    trimmed,
  );
  if (dmyMatch) {
    const [, dd, mm, yyyy, hh = "0", min = "0", ss = "0"] = dmyMatch;
    const date = new Date(
      Number(yyyy),
      Number(mm) - 1,
      Number(dd),
      Number(hh),
      Number(min),
      Number(ss),
    );
    if (
      date.getMonth() === Number(mm) - 1 &&
      date.getDate() === Number(dd)
    ) {
      return date;
    }
  }

  return null;
}

export function mapRowToTradeInput(
  row: Record<string, string>,
  mapping: CsvColumnMapping,
): { parsed: CreateTradeInput | null; errors: string[] } {
  const errors: string[] = [];

  const symbol = row[mapping.symbol]?.trim();
  if (!symbol) errors.push("symbol is required");

  const segment = row[mapping.segment] ? normalizeSegment(row[mapping.segment]) : null;
  if (!segment) errors.push(`segment "${row[mapping.segment] ?? ""}" is not recognized`);

  const side = row[mapping.side] ? normalizeSide(row[mapping.side]) : null;
  if (!side) errors.push(`side "${row[mapping.side] ?? ""}" is not recognized`);

  const quantity = Number(row[mapping.quantity]);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    errors.push("quantity must be a positive number");
  }

  const price = Number(row[mapping.price]);
  if (!Number.isFinite(price) || price <= 0) {
    errors.push("price must be a positive number");
  }

  let fees = 0;
  if (mapping.fees && row[mapping.fees]) {
    fees = Number(row[mapping.fees]);
    if (!Number.isFinite(fees) || fees < 0) {
      errors.push("fees must be zero or a positive number");
      fees = 0;
    }
  }

  const tradedAtRaw = row[mapping.tradedAt];
  const tradedAt = tradedAtRaw ? normalizeTradedAt(tradedAtRaw) : null;
  if (!tradedAt) {
    errors.push(`tradedAt "${tradedAtRaw ?? ""}" could not be parsed`);
  }

  if (errors.length > 0 || !segment || !side || !tradedAt) {
    return { parsed: null, errors };
  }

  return {
    parsed: {
      symbol,
      segment,
      side,
      quantity,
      price,
      fees,
      tradedAt: tradedAt.toISOString(),
    },
    errors: [],
  };
}

export function buildCsvImportPreview(
  rows: Record<string, string>[],
  mapping: CsvColumnMapping,
  sampleSize = 20,
): CsvImportPreview {
  let validRows = 0;
  let invalidRows = 0;
  const sample: CsvImportPreviewRow[] = [];

  rows.forEach((raw, index) => {
    const { parsed, errors } = mapRowToTradeInput(raw, mapping);
    if (parsed) validRows += 1;
    else invalidRows += 1;

    if (index < sampleSize) {
      sample.push({ rowNumber: index + 1, raw, parsed, errors });
    }
  });

  return { totalRows: rows.length, validRows, invalidRows, sample };
}

/** Dedupe key for skipping rows that are exact repeats of a trade already
 * imported — same symbol/side/qty/price/timestamp for the same user. Not
 * a substitute for the (userId, externalTradeId) unique constraint, which
 * only applies once broker sync exists; this covers re-uploading the same
 * CSV file twice.
 *
 * Cheap first pass only — see `isFuzzyDuplicate` below for the looser
 * check TradesService.commitCsv actually applies when this exact key
 * doesn't match. Kept because an exact-key Set lookup is O(1) and
 * catches the overwhelmingly common case (byte-identical re-upload)
 * without the O(n) fuzzy scan.
 */
export function tradeDedupeKey(trade: CreateTradeInput): string {
  return [trade.symbol, trade.segment, trade.side, trade.quantity, trade.price, trade.tradedAt].join(
    "|",
  );
}

/** Small absolute rupee tolerance for price comparison in
 * `isFuzzyDuplicate` — a broker's CSV export re-downloaded later can
 * round the price column differently (e.g. "245.65" vs "245.6500", or a
 * weighted-average fill price rounded to a different number of decimal
 * places) even though it's describing the exact same execution. */
const FUZZY_PRICE_TOLERANCE = 0.01;

export interface TradeForFuzzyDedupe {
  symbol: string;
  segment: TradeSegment;
  side: TradeSide;
  quantity: number;
  price: number;
  tradedAt: string; // ISO 8601
}

/**
 * Looser duplicate check than `tradeDedupeKey`'s exact match — same
 * symbol/segment/side/quantity, price within FUZZY_PRICE_TOLERANCE, and
 * the SAME CALENDAR DAY rather than the exact same instant (a CSV
 * export's timestamp column is sometimes date-only, or truncated to a
 * different precision than what's already stored, even for the same
 * fill). This is the exact gap the README flagged: "a broker export with
 * slightly different rounding on a re-upload won't be caught" by the
 * exact-match key alone.
 *
 * Mirrors packages/domain-logic's resolveBatch (broker-sync conflict
 * resolution), which already treats "same calendar day" rather than
 * "same instant" as a match for the same reason — see
 * conflict-resolution/resolve-trade.ts's `sameCalendarDay`. That
 * function isn't imported directly here to avoid a domain-logic
 * dependency in what's otherwise a self-contained apps/core business-logic
 * module; the one-line day-comparison is duplicated deliberately rather
 * than shared, same tradeoff apps/web's offline match-trade.ts already
 * documents making.
 */
export function isFuzzyDuplicate(a: TradeForFuzzyDedupe, b: TradeForFuzzyDedupe): boolean {
  if (a.symbol.toUpperCase() !== b.symbol.toUpperCase()) return false;
  if (a.segment !== b.segment) return false;
  if (a.side !== b.side) return false;
  if (a.quantity !== b.quantity) return false;
  if (Math.abs(a.price - b.price) > FUZZY_PRICE_TOLERANCE) return false;
  return sameCalendarDay(a.tradedAt, b.tradedAt);
}

function sameCalendarDay(a: string, b: string): boolean {
  return new Date(a).toISOString().slice(0, 10) === new Date(b).toISOString().slice(0, 10);
}
