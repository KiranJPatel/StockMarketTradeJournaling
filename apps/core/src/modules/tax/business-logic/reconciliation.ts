import { TradeSide } from "@stock-journal/shared";

export interface ContractNoteEntryForMatch {
  id: string;
  tradeDate: string; // YYYY-MM-DD
  symbol: string;
  side: TradeSide;
  quantity: number;
  price: number;
  fees: number;
}

export interface TradeForReconciliation {
  id: string;
  symbol: string;
  side: TradeSide;
  quantity: number;
  price: number;
  fees: number;
  tradedAt: string;
}

export interface FieldDiscrepancy {
  field: "quantity" | "price" | "fees";
  contractNoteValue: number;
  tradeValue: number;
}

export type ReconciliationResult =
  | { status: "MATCHED"; contractNoteEntryId: string; tradeId: string }
  | { status: "DISCREPANCY"; contractNoteEntryId: string; tradeId: string; discrepancies: FieldDiscrepancy[] }
  | { status: "UNMATCHED"; contractNoteEntryId: string };

const PRICE_TOLERANCE = 0.01; // ₹0.01 — accounts for rounding, not a real discrepancy
const QUANTITY_TOLERANCE = 1e-9;

/**
 * Matches one contract note entry against a user's recorded trades on
 * the same calendar day, symbol, and side (the broker's contract note is
 * authoritative on WHAT was traded; this checks whether our recorded
 * quantity/price/fees agree with it). Deliberately does not attempt
 * fuzzy matching across days or sides — a contract note entry that
 * doesn't match on those exact facts is UNMATCHED, not "probably this
 * other trade," since silently guessing at the wrong trade is worse than
 * surfacing "we don't have a record of this" for the user to resolve.
 *
 * Caller contract: same as domain-logic's resolveBatch (Phase 2) — when
 * reconciling a BATCH of entries against one trade pool, remove a
 * matched trade from the candidate pool before matching the next entry,
 * or two entries could both match the same trade. See
 * `reconcileBatch` below.
 */
export function reconcileContractNoteEntry(
  entry: ContractNoteEntryForMatch,
  candidateTrades: TradeForReconciliation[],
): ReconciliationResult {
  const candidate = candidateTrades.find(
    (t) => t.symbol === entry.symbol && t.side === entry.side && sameCalendarDay(t.tradedAt, entry.tradeDate),
  );

  if (!candidate) {
    return { status: "UNMATCHED", contractNoteEntryId: entry.id };
  }

  const discrepancies: FieldDiscrepancy[] = [];
  if (Math.abs(candidate.quantity - entry.quantity) > QUANTITY_TOLERANCE) {
    discrepancies.push({ field: "quantity", contractNoteValue: entry.quantity, tradeValue: candidate.quantity });
  }
  if (Math.abs(candidate.price - entry.price) > PRICE_TOLERANCE) {
    discrepancies.push({ field: "price", contractNoteValue: entry.price, tradeValue: candidate.price });
  }
  if (Math.abs(candidate.fees - entry.fees) > PRICE_TOLERANCE) {
    discrepancies.push({ field: "fees", contractNoteValue: entry.fees, tradeValue: candidate.fees });
  }

  if (discrepancies.length > 0) {
    return { status: "DISCREPANCY", contractNoteEntryId: entry.id, tradeId: candidate.id, discrepancies };
  }
  return { status: "MATCHED", contractNoteEntryId: entry.id, tradeId: candidate.id };
}

export function reconcileBatch(
  entries: ContractNoteEntryForMatch[],
  trades: TradeForReconciliation[],
): ReconciliationResult[] {
  let pool = trades;
  const results: ReconciliationResult[] = [];

  for (const entry of entries) {
    const result = reconcileContractNoteEntry(entry, pool);
    results.push(result);
    if (result.status === "MATCHED" || result.status === "DISCREPANCY") {
      pool = pool.filter((t) => t.id !== result.tradeId);
    }
  }

  return results;
}

function sameCalendarDay(tradedAtIso: string, tradeDateYmd: string): boolean {
  return tradedAtIso.slice(0, 10) === tradeDateYmd;
}
