import { PerformanceSummary } from "@stock-journal/shared";

function formatInr(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}₹${Math.abs(value).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

export function SummaryStrip({ summary }: { summary: PerformanceSummary }) {
  const stats: { label: string; value: string; tone?: "profit" | "loss" }[] = [
    {
      label: "Total P&L",
      value: formatInr(summary.totalPnl),
      tone: summary.totalPnl >= 0 ? "profit" : "loss",
    },
    { label: "Win rate", value: `${(summary.winRate * 100).toFixed(1)}%` },
    { label: "Closed trades", value: `${summary.closedTrades}` },
    { label: "Avg win", value: formatInr(summary.avgWin), tone: "profit" },
    { label: "Avg loss", value: formatInr(summary.avgLoss), tone: "loss" },
    {
      label: "Profit factor",
      value: summary.profitFactor === null ? "—" : summary.profitFactor.toFixed(2),
    },
  ];

  return (
    <div className="grid grid-cols-2 divide-x divide-rule border border-rule sm:grid-cols-3 lg:grid-cols-6">
      {stats.map((stat) => (
        <div key={stat.label} className="px-4 py-4">
          <p className="text-xs uppercase tracking-wider text-ink-soft">{stat.label}</p>
          <p
            className={
              "mt-1 font-mono text-lg " +
              (stat.tone === "profit" ? "text-profit" : stat.tone === "loss" ? "text-loss" : "text-ink")
            }
          >
            {stat.value}
          </p>
        </div>
      ))}
    </div>
  );
}
