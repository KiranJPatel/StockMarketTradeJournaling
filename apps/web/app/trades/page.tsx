"use client";

import { useCallback, useEffect, useState } from "react";
import { CursorPage, Trade } from "@stock-journal/shared";
import { AppShell } from "@/components/app-shell";
import { AuthGuard } from "@/components/auth-guard";
import { AddTradeForm } from "@/components/trades/add-trade-form";
import { CsvImportPanel } from "@/components/trades/csv-import";
import { TradeTable } from "@/components/trades/trade-table";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

export default function TradesPage() {
  return (
    <AuthGuard>
      <AppShell>
        <TradesContent />
      </AppShell>
    </AuthGuard>
  );
}

type Panel = "none" | "add" | "csv";

function TradesContent() {
  const [trades, setTrades] = useState<Trade[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [panel, setPanel] = useState<Panel>("none");

  const load = useCallback(async (afterCursor: string | null, replace: boolean) => {
    setLoading(true);
    const params = new URLSearchParams();
    if (afterCursor) params.set("cursor", afterCursor);
    const page: CursorPage<Trade> = await api.trades.list(params);
    setTrades((prev) => (replace ? page.data : [...prev, ...page.data]));
    setCursor(page.pageInfo.nextCursor);
    setHasMore(page.pageInfo.hasMore);
    setLoading(false);
  }, []);

  useEffect(() => {
    // See the equivalent comment in trades/[id]/page.tsx — `load` is
    // reused by the "Load more" button, not effect-only.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(null, true);
  }, [load]);

  function onChanged() {
    setPanel("none");
    void load(null, true);
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h1 className="font-[family-name:var(--font-display)] text-4xl italic text-ink">Trades</h1>
        <div className="flex gap-3">
          <Button variant="secondary" onClick={() => setPanel(panel === "csv" ? "none" : "csv")}>
            Import CSV
          </Button>
          <Button onClick={() => setPanel(panel === "add" ? "none" : "add")}>Add trade</Button>
        </div>
      </div>

      {panel === "add" && <AddTradeForm onCreated={onChanged} onCancel={() => setPanel("none")} />}
      {panel === "csv" && <CsvImportPanel onImported={onChanged} onCancel={() => setPanel("none")} />}

      <TradeTable trades={trades} />

      {hasMore && (
        <Button variant="secondary" disabled={loading} onClick={() => void load(cursor, false)}>
          {loading ? "Loading…" : "Load more"}
        </Button>
      )}
    </div>
  );
}
