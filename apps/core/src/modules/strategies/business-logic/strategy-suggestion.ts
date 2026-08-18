import { TradeSegment } from "@stock-journal/shared";

export interface SuggestableTrade {
  id: string;
  symbol: string;
  segment: TradeSegment;
  tradedAt: string;
}

export interface StrategySuggestion {
  underlying: string;
  tradeIds: string[];
  windowStart: string;
  windowEnd: string;
}

const DEFAULT_WINDOW_MS = 5 * 60_000; // 5 minutes

/**
 * Pulls the underlying out of an NSE-style F&O trading symbol by taking
 * the leading run of letters — "NIFTY26MAR25000CE" -> "NIFTY",
 * "BANKNIFTY26MARFUT" -> "BANKNIFTY". This is a heuristic over a
 * convention, not a guarantee: it assumes the underlying name itself
 * contains no digits (true for every NSE index/equity underlying at
 * time of writing) and that expiry/strike/option-type always follows
 * immediately. A malformed or unrecognized symbol throws rather than
 * silently grouping it under a wrong/empty underlying.
 */
export function extractUnderlying(symbol: string): string {
  const match = /^[A-Z]+/.exec(symbol.toUpperCase());
  if (!match || match[0].length === 0) {
    throw new Error(`Cannot extract an underlying from symbol "${symbol}"`);
  }
  return match[0];
}

/**
 * Suggests strategy groupings for a user's UNGROUPED F&O trades (equity
 * trades never participate — "strategy" here specifically means
 * multi-leg options/futures positions). Caller contract: pass only
 * trades that aren't already a StrategyLeg of some other strategy —
 * this function has no way to know that on its own, and re-suggesting
 * an already-grouped trade would be confusing rather than helpful.
 *
 * Grouping: trades sharing an underlying are clustered by time using
 * single-linkage — consecutive trades (sorted by tradedAt) within
 * `windowMs` of each other join the same cluster; a gap larger than that
 * starts a new one. A cluster only becomes a suggestion once it has 2+
 * trades — a lone trade isn't a "strategy" in any useful sense.
 */
export function suggestStrategies(
  trades: SuggestableTrade[],
  windowMs = DEFAULT_WINDOW_MS,
): StrategySuggestion[] {
  const fnoTrades = trades.filter(
    (t) => t.segment === "FNO_OPTIONS" || t.segment === "FNO_FUTURES",
  );

  const byUnderlying = new Map<string, SuggestableTrade[]>();
  for (const trade of fnoTrades) {
    const underlying = extractUnderlying(trade.symbol);
    const group = byUnderlying.get(underlying) ?? [];
    group.push(trade);
    byUnderlying.set(underlying, group);
  }

  const suggestions: StrategySuggestion[] = [];

  for (const [underlying, group] of byUnderlying) {
    const sorted = [...group].sort(
      (a, b) => new Date(a.tradedAt).getTime() - new Date(b.tradedAt).getTime(),
    );

    let cluster: SuggestableTrade[] = [];
    for (const trade of sorted) {
      const last = cluster.at(-1);
      const gap = last ? new Date(trade.tradedAt).getTime() - new Date(last.tradedAt).getTime() : 0;

      if (last && gap > windowMs) {
        pushIfMultiLeg(suggestions, underlying, cluster);
        cluster = [trade];
      } else {
        cluster.push(trade);
      }
    }
    pushIfMultiLeg(suggestions, underlying, cluster);
  }

  return suggestions.sort((a, b) => a.windowStart.localeCompare(b.windowStart));
}

function pushIfMultiLeg(
  suggestions: StrategySuggestion[],
  underlying: string,
  cluster: SuggestableTrade[],
): void {
  if (cluster.length < 2) return;
  suggestions.push({
    underlying,
    tradeIds: cluster.map((t) => t.id),
    windowStart: cluster[0].tradedAt,
    windowEnd: cluster.at(-1)!.tradedAt,
  });
}
