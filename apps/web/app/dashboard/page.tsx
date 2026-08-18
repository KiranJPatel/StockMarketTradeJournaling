"use client";

import { useEffect, useState } from "react";
import { AnalyticsOverview } from "@stock-journal/shared";
import { AppShell } from "@/components/app-shell";
import { AuthGuard } from "@/components/auth-guard";
import { CalendarStamps } from "@/components/dashboard/calendar-stamps";
import { EquityCurveChart } from "@/components/dashboard/equity-curve";
import { SummaryStrip } from "@/components/dashboard/summary-strip";
import { api } from "@/lib/api-client";

export default function DashboardPage() {
  return (
    <AuthGuard>
      <AppShell>
        <DashboardContent />
      </AppShell>
    </AuthGuard>
  );
}

function DashboardContent() {
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.analytics
      .overview()
      .then(setOverview)
      .catch(() => setError("Couldn't load your ledger. Try refreshing."));
  }, []);

  return (
    <div className="flex flex-col gap-8">
      <div>
        <p className="text-xs uppercase tracking-[0.2em] text-ink-soft">
          {overview
            ? `${overview.range.from.slice(0, 10)} — ${overview.range.to.slice(0, 10)}`
            : "Loading period…"}
        </p>
        <h1 className="mt-1 font-[family-name:var(--font-display)] text-4xl italic text-ink">
          Your ledger
        </h1>
      </div>

      {error && <p className="text-sm text-loss">{error}</p>}

      {overview && (
        <>
          <SummaryStrip summary={overview.summary} />

          <section>
            <h2 className="mb-3 text-sm font-medium uppercase tracking-wider text-ink-soft">
              Equity curve
            </h2>
            <EquityCurveChart data={overview.equityCurve} />
          </section>

          <section>
            <h2 className="mb-3 text-sm font-medium uppercase tracking-wider text-ink-soft">
              Daily stamps
            </h2>
            <CalendarStamps days={overview.calendar} />
          </section>
        </>
      )}
    </div>
  );
}
