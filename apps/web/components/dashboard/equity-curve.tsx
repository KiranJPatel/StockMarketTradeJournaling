"use client";

import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { EquityCurvePoint } from "@stock-journal/shared";

const INK = "#1c2521";
const RULE = "#c7ccc0";
const PROFIT = "#1f7a4d";
const LOSS = "#a33b3b";

export function EquityCurveChart({ data }: { data: EquityCurvePoint[] }) {
  if (data.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center border border-dashed border-rule text-sm text-ink-soft">
        No closed positions in this range yet.
      </div>
    );
  }

  const latest = data.at(-1)!.cumulativePnl;
  const lineColor = latest >= 0 ? PROFIT : LOSS;

  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid stroke={RULE} strokeDasharray="1 4" vertical={false} />
          <XAxis
            dataKey="date"
            tick={{ fontFamily: "var(--font-mono)", fontSize: 11, fill: INK }}
            tickLine={false}
            axisLine={{ stroke: RULE }}
            tickFormatter={(value: string) => value.slice(5)}
            minTickGap={32}
          />
          <YAxis
            tick={{ fontFamily: "var(--font-mono)", fontSize: 11, fill: INK }}
            tickLine={false}
            axisLine={false}
            width={64}
            tickFormatter={(value: number) => `₹${value.toLocaleString("en-IN")}`}
          />
          <Tooltip
            contentStyle={{
              border: `1px solid ${RULE}`,
              borderRadius: 4,
              fontFamily: "var(--font-mono)",
              fontSize: 12,
            }}
            formatter={(value: number) => [`₹${value.toLocaleString("en-IN")}`, "Cumulative P&L"]}
            labelStyle={{ fontFamily: "var(--font-sans)", fontWeight: 600 }}
          />
          {/* Tick marks at every data point — evokes a price-tick tape
              rather than a smooth generic area chart. */}
          <Line
            type="linear"
            dataKey="cumulativePnl"
            stroke={lineColor}
            strokeWidth={1.5}
            dot={{ r: 2, fill: lineColor, strokeWidth: 0 }}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
