import Link from "next/link";
import { Trade } from "@stock-journal/shared";

export function TradeTable({ trades }: { trades: Trade[] }) {
  if (trades.length === 0) {
    return (
      <p className="border border-dashed border-rule p-8 text-center text-sm text-ink-soft">
        No trades yet. Log one above, or import a broker CSV.
      </p>
    );
  }

  return (
    <table className="w-full border border-rule text-sm">
      <thead>
        <tr className="border-b border-rule bg-paper-raised text-left text-xs uppercase tracking-wider text-ink-soft">
          <th className="px-3 py-2 font-medium">Date</th>
          <th className="px-3 py-2 font-medium">Symbol</th>
          <th className="px-3 py-2 font-medium">Segment</th>
          <th className="px-3 py-2 font-medium">Side</th>
          <th className="px-3 py-2 text-right font-medium">Qty</th>
          <th className="px-3 py-2 text-right font-medium">Price</th>
          <th className="px-3 py-2 text-right font-medium">Fees</th>
        </tr>
      </thead>
      <tbody className="font-mono">
        {trades.map((trade) => (
          <tr key={trade.id} className="border-b border-rule last:border-0 hover:bg-paper-raised">
            <td className="px-3 py-2">
              <Link href={`/trades/${trade.id}`} className="hover:underline">
                {trade.tradedAt.slice(0, 10)}
              </Link>
            </td>
            <td className="px-3 py-2">{trade.symbol}</td>
            <td className="px-3 py-2 text-xs text-ink-soft">{trade.segment.replace("_", " ")}</td>
            <td className={"px-3 py-2 " + (trade.side === "BUY" ? "text-profit" : "text-loss")}>
              {trade.side}
            </td>
            <td className="px-3 py-2 text-right">{trade.quantity}</td>
            <td className="px-3 py-2 text-right">₹{trade.price.toLocaleString("en-IN")}</td>
            <td className="px-3 py-2 text-right text-ink-soft">₹{trade.fees.toLocaleString("en-IN")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
