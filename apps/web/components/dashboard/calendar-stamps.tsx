"use client";

import { CalendarHeatmapDay } from "@stock-journal/shared";

/** Groups days into ISO weeks (Mon-start) for a passbook-ledger grid,
 * newest week last, mirroring how a physical ledger reads top-to-bottom /
 * left-to-right across pages. */
function toWeeks(days: CalendarHeatmapDay[]): (CalendarHeatmapDay | null)[][] {
  if (days.length === 0) return [];
  const byDate = new Map(days.map((d) => [d.date, d]));
  const start = new Date(days[0].date);
  const end = new Date(days.at(-1)!.date);

  // Back up to the preceding Monday so the grid's first column is aligned.
  const dow = (start.getDay() + 6) % 7; // 0 = Monday
  start.setDate(start.getDate() - dow);

  const weeks: (CalendarHeatmapDay | null)[][] = [];
  const cursor = new Date(start);
  let week: (CalendarHeatmapDay | null)[] = [];

  while (cursor <= end) {
    const key = cursor.toISOString().slice(0, 10);
    week.push(byDate.get(key) ?? { date: key, pnl: 0, tradeCount: 0 });
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
    cursor.setDate(cursor.getDate() + 1);
  }
  if (week.length > 0) weeks.push(week);
  return weeks;
}

function stampSize(pnl: number, maxAbsPnl: number): number {
  if (maxAbsPnl === 0) return 10;
  const ratio = Math.min(1, Math.abs(pnl) / maxAbsPnl);
  return 10 + ratio * 14; // 10px..24px
}

export function CalendarStamps({ days }: { days: CalendarHeatmapDay[] }) {
  const weeks = toWeeks(days);
  const maxAbsPnl = Math.max(1, ...days.map((d) => Math.abs(d.pnl)));

  if (weeks.length === 0) {
    return <p className="text-sm text-ink-soft">No trading days in this range yet.</p>;
  }

  return (
    <div className="flex gap-1.5 overflow-x-auto pb-2">
      {weeks.map((week, wi) => (
        <div key={wi} className="flex flex-col gap-1.5">
          {week.map((day, di) =>
            day ? (
              <div
                key={di}
                className="stamp"
                data-sign={day.tradeCount === 0 ? "flat" : day.pnl > 0 ? "profit" : day.pnl < 0 ? "loss" : "flat"}
                style={{ width: stampSize(day.pnl, maxAbsPnl), height: stampSize(day.pnl, maxAbsPnl) }}
                title={`${day.date}: ${day.tradeCount} trade${day.tradeCount === 1 ? "" : "s"}, ₹${day.pnl.toLocaleString("en-IN")}`}
              />
            ) : (
              <div key={di} className="h-[10px] w-[10px]" />
            ),
          )}
        </div>
      ))}
    </div>
  );
}
