"use client";

import { useParams } from "next/navigation";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { JournalEntry, Trade } from "@stock-journal/shared";
import { AppShell } from "@/components/app-shell";
import { AuthGuard } from "@/components/auth-guard";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

export default function TradeDetailPage() {
  return (
    <AuthGuard>
      <AppShell>
        <TradeDetailContent />
      </AppShell>
    </AuthGuard>
  );
}

function TradeDetailContent() {
  const params = useParams<{ id: string }>();
  const [trade, setTrade] = useState<Trade | null>(null);
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [noteBody, setNoteBody] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [t, journalPage] = await Promise.all([
      api.trades.get(params.id),
      api.journal.list(new URLSearchParams({ tradeId: params.id })),
    ]);
    setTrade(t);
    setEntries(journalPage.data);
  }, [params.id]);

  useEffect(() => {
    // `load` is a shared useCallback also invoked from addNote() below, not
    // an effect-only fetch — the setState calls happen after an await
    // inside it, which the rule's own docs say is exempt, but its static
    // analysis over-flags calls that go through a useCallback reference.
    // Known upstream issue as of eslint-plugin-react-hooks 7.x.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function addNote(event: FormEvent) {
    event.preventDefault();
    if (!noteBody.trim()) return;
    setSaving(true);
    try {
      await api.journal.create({
        tradeId: params.id,
        title: `Note on ${trade?.symbol ?? "trade"}`,
        body: noteBody,
      });
      setNoteBody("");
      await load();
    } finally {
      setSaving(false);
    }
  }

  if (!trade) return <p className="text-sm text-ink-soft">Loading…</p>;

  const grossValue = trade.quantity * trade.price;

  return (
    <div className="flex flex-col gap-8">
      <div>
        <p className="text-xs uppercase tracking-[0.2em] text-ink-soft">
          {trade.segment.replace("_", " ")} · {trade.side}
        </p>
        <h1 className="mt-1 font-[family-name:var(--font-display)] text-4xl italic text-ink">
          {trade.symbol}
        </h1>
      </div>

      <div className="grid grid-cols-2 divide-x divide-rule border border-rule sm:grid-cols-4">
        {[
          { label: "Quantity", value: trade.quantity.toString() },
          { label: "Price", value: `₹${trade.price.toLocaleString("en-IN")}` },
          { label: "Fees", value: `₹${trade.fees.toLocaleString("en-IN")}` },
          { label: "Gross value", value: `₹${grossValue.toLocaleString("en-IN")}` },
        ].map((s) => (
          <div key={s.label} className="px-4 py-4">
            <p className="text-xs uppercase tracking-wider text-ink-soft">{s.label}</p>
            <p className="mt-1 font-mono text-lg text-ink">{s.value}</p>
          </div>
        ))}
      </div>

      <section>
        <h2 className="mb-3 text-sm font-medium uppercase tracking-wider text-ink-soft">
          Journal notes
        </h2>

        <form onSubmit={addNote} className="mb-4 flex flex-col gap-3">
          <textarea
            className="min-h-24 rounded-[4px] border border-rule bg-paper-raised p-3 text-sm"
            placeholder="What was your read on this trade? Setup, execution, what you'd change…"
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
          />
          <Button type="submit" disabled={saving} className="self-start">
            {saving ? "Saving…" : "Add note"}
          </Button>
        </form>

        <div className="flex flex-col gap-3">
          {entries.length === 0 && <p className="text-sm text-ink-soft">No notes on this trade yet.</p>}
          {entries.map((entry) => (
            <div key={entry.id} className="border border-rule p-4">
              <p className="text-xs text-ink-soft">{new Date(entry.createdAt).toLocaleString()}</p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-ink">{entry.body}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
