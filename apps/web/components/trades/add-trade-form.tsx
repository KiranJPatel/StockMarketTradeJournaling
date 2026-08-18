"use client";

import { FormEvent, useState } from "react";
import { CreateTradeInput, TradeSegment, TradeSide } from "@stock-journal/shared";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { isApiError } from "@/lib/auth-context";
import { api } from "@/lib/api-client";
import { enqueueTrade } from "@/lib/offline/offline-queue";

const SEGMENTS: TradeSegment[] = ["EQUITY_DELIVERY", "EQUITY_INTRADAY", "FNO_FUTURES", "FNO_OPTIONS"];
const SIDES: TradeSide[] = ["BUY", "SELL"];

export function AddTradeForm({ onCreated, onCancel }: { onCreated: () => void; onCancel: () => void }) {
  const [form, setForm] = useState({
    symbol: "",
    segment: "EQUITY_DELIVERY" as TradeSegment,
    side: "BUY" as TradeSide,
    quantity: "",
    price: "",
    fees: "",
    tradedAt: new Date().toISOString().slice(0, 16),
  });
  const [error, setError] = useState<string | null>(null);
  const [queuedOffline, setQueuedOffline] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setQueuedOffline(false);
    setSubmitting(true);
    const input: CreateTradeInput = {
      symbol: form.symbol.trim().toUpperCase(),
      segment: form.segment,
      side: form.side,
      quantity: Number(form.quantity),
      price: Number(form.price),
      fees: form.fees ? Number(form.fees) : undefined,
      tradedAt: new Date(form.tradedAt).toISOString(),
    };

    // Skip the network round-trip entirely when already known offline —
    // go straight to the queue. When online but the request still fails
    // (a genuine network error, not a validation/auth error the server
    // rejected), queue it too rather than losing what the user typed;
    // reconnect-sync.ts picks it up on the next 'online' event. Unlike
    // a successful save, this does NOT call onCreated() — that closes
    // the whole panel, which would hide the "queued offline" message
    // before anyone could read it. The form just resets in place instead.
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      await enqueueTrade(input);
      setQueuedOffline(true);
      resetForm();
      setSubmitting(false);
      return;
    }

    try {
      await api.trades.create(input);
      onCreated();
    } catch (err) {
      if (isApiError(err)) {
        setError(err.problem.title); // a real server-side rejection (validation etc.) — don't queue
      } else {
        await enqueueTrade(input); // network-level failure — likely offline
        setQueuedOffline(true);
        resetForm();
      }
    } finally {
      setSubmitting(false);
    }
  }

  function resetForm(): void {
    setForm({
      symbol: "",
      segment: "EQUITY_DELIVERY",
      side: "BUY",
      quantity: "",
      price: "",
      fees: "",
      tradedAt: new Date().toISOString().slice(0, 16),
    });
  }

  return (
    <form onSubmit={onSubmit} className="border border-rule bg-paper-raised p-5">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
        <Field
          label="Symbol"
          required
          value={form.symbol}
          onChange={(e) => setForm({ ...form, symbol: e.target.value.toUpperCase() })}
        />
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium uppercase tracking-wider text-ink-soft">Segment</label>
          <select
            className="rounded-[4px] border border-rule bg-paper-raised px-3 py-2 text-sm"
            value={form.segment}
            onChange={(e) => setForm({ ...form, segment: e.target.value as TradeSegment })}
          >
            {SEGMENTS.map((s) => (
              <option key={s} value={s}>
                {s.replace("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium uppercase tracking-wider text-ink-soft">Side</label>
          <select
            className="rounded-[4px] border border-rule bg-paper-raised px-3 py-2 text-sm"
            value={form.side}
            onChange={(e) => setForm({ ...form, side: e.target.value as TradeSide })}
          >
            {SIDES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <Field
          label="Quantity"
          type="number"
          min={0}
          step="any"
          required
          value={form.quantity}
          onChange={(e) => setForm({ ...form, quantity: e.target.value })}
        />
        <Field
          label="Price"
          type="number"
          min={0}
          step="any"
          required
          value={form.price}
          onChange={(e) => setForm({ ...form, price: e.target.value })}
        />
        <Field
          label="Fees"
          type="number"
          min={0}
          step="any"
          value={form.fees}
          onChange={(e) => setForm({ ...form, fees: e.target.value })}
        />
        <Field
          label="Traded at"
          type="datetime-local"
          required
          value={form.tradedAt}
          onChange={(e) => setForm({ ...form, tradedAt: e.target.value })}
          className="col-span-2"
        />
      </div>
      {error && <p className="mt-3 text-sm text-loss">{error}</p>}
      {queuedOffline && (
        <p className="mt-3 text-sm text-accent">
          You&apos;re offline — this trade is queued and will sync automatically once you&apos;re back online.
        </p>
      )}
      <div className="mt-4 flex gap-3">
        <Button type="submit" disabled={submitting}>
          {submitting ? "Saving…" : "Save trade"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
