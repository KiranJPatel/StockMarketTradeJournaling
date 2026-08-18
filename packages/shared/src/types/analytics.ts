export interface EquityCurvePoint {
  date: string; // YYYY-MM-DD
  cumulativePnl: number;
  cumulativePnlPct: number;
}

export interface CalendarHeatmapDay {
  date: string; // YYYY-MM-DD
  pnl: number;
  tradeCount: number;
}

export interface PerformanceSummary {
  totalTrades: number;
  closedTrades: number;
  winRate: number; // 0..1
  avgWin: number;
  avgLoss: number;
  /** avgWin / abs(avgLoss); null when there are no losing trades yet. */
  profitFactor: number | null;
  totalPnl: number;
  totalFees: number;
}

export interface AnalyticsOverview {
  range: { from: string; to: string };
  summary: PerformanceSummary;
  equityCurve: EquityCurvePoint[];
  calendar: CalendarHeatmapDay[];
}

export interface PerformanceBucket {
  label: string;
  totalPnl: number;
  closedTrades: number;
  winRate: number;
}

/** Deliberately NOT `extends PerformanceBucket` — a tag bucket has no
 * meaningful "label" distinct from its `tag`, so requiring one (as an
 * earlier version of this type did, via inheritance) just produced
 * objects missing a field TypeScript correctly flagged as required. */
export interface TagPerformanceBucket {
  tag: string;
  totalPnl: number;
  closedTrades: number;
  winRate: number;
}

export interface AnalyticsDeepDive {
  range: { from: string; to: string };
  bySegment: PerformanceBucket[];
  byDayOfWeek: PerformanceBucket[];
  byMonth: PerformanceBucket[];
  byTag: TagPerformanceBucket[];
}
