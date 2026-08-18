/**
 * Domain types shared between apps/core (source of truth) and apps/web
 * (consumes these as API response shapes). Keep these framework-free —
 * no Prisma types, no class-validator decorators — so apps/web never
 * needs to depend on the backend's ORM.
 */

export type TradeSide = "BUY" | "SELL";

/**
 * Segment drives both dashboard grouping and, eventually, tax
 * classification (speculative vs. non-speculative vs. F&O). Kept as a
 * flat enum now; the Tax module (Phase 4) maps this to assessment-year
 * rules rather than this enum encoding tax logic itself.
 */
export type TradeSegment =
  | "EQUITY_DELIVERY"
  | "EQUITY_INTRADAY"
  | "FNO_FUTURES"
  | "FNO_OPTIONS";

export type TradeSource = "MANUAL" | "CSV_IMPORT" | "BROKER_SYNC";

export interface Trade {
  id: string;
  userId: string;
  symbol: string;
  segment: TradeSegment;
  side: TradeSide;
  quantity: number;
  price: number;
  fees: number;
  tradedAt: string; // ISO 8601
  source: TradeSource;
  /** Set only once broker sync (Phase 2) exists; null for MANUAL/CSV_IMPORT. */
  externalTradeId: string | null;
  brokerConnectionId: string | null;
  notes: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateTradeInput {
  symbol: string;
  segment: TradeSegment;
  side: TradeSide;
  quantity: number;
  price: number;
  fees?: number;
  tradedAt: string;
  notes?: string;
  tags?: string[];
}

export type UpdateTradeInput = Partial<CreateTradeInput>;

/** Column mapping the user confirms before a CSV import is committed. */
export interface CsvColumnMapping {
  symbol: string;
  segment: string;
  side: string;
  quantity: string;
  price: string;
  fees?: string;
  tradedAt: string;
}

export interface CsvImportPreviewRow {
  rowNumber: number;
  raw: Record<string, string>;
  parsed: CreateTradeInput | null;
  errors: string[];
}

export interface CsvImportPreview {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  sample: CsvImportPreviewRow[];
}

export interface CsvImportResult {
  imported: number;
  skippedDuplicates: number;
  failed: number;
}
