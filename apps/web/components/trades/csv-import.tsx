"use client";

import { ChangeEvent, useState } from "react";
import { CsvColumnMapping, CsvImportPreview, CsvImportResult } from "@stock-journal/shared";
import { Button } from "@/components/ui/button";
import { isApiError } from "@/lib/auth-context";
import { api } from "@/lib/api-client";

const REQUIRED_FIELDS: (keyof CsvColumnMapping)[] = [
  "symbol",
  "segment",
  "side",
  "quantity",
  "price",
  "tradedAt",
];
const OPTIONAL_FIELDS: (keyof CsvColumnMapping)[] = ["fees"];

function parseHeaderRow(text: string): string[] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  return firstLine.split(",").map((h) => h.trim().replace(/^\uFEFF/, ""));
}

export function CsvImportPanel({ onImported, onCancel }: { onImported: () => void; onCancel: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Partial<CsvColumnMapping>>({});
  const [preview, setPreview] = useState<CsvImportPreview | null>(null);
  const [result, setResult] = useState<CsvImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0] ?? null;
    setFile(selected);
    setPreview(null);
    setResult(null);
    if (!selected) return;
    const text = await selected.text();
    const detected = parseHeaderRow(text);
    setHeaders(detected);
    // Best-effort auto-map by matching header names case-insensitively.
    const auto: Partial<CsvColumnMapping> = {};
    for (const field of [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]) {
      const match = detected.find((h) => h.toLowerCase() === field.toLowerCase());
      if (match) auto[field] = match;
    }
    setMapping(auto);
  }

  const mappingComplete = REQUIRED_FIELDS.every((f) => mapping[f]);

  async function onPreview() {
    if (!file || !mappingComplete) return;
    setBusy(true);
    setError(null);
    try {
      const p = await api.trades.previewCsv(file, mapping as CsvColumnMapping);
      setPreview(p);
    } catch (err) {
      setError(isApiError(err) ? err.problem.title : "Couldn't preview that file.");
    } finally {
      setBusy(false);
    }
  }

  async function onCommit() {
    if (!file || !mappingComplete) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.trades.commitCsv(file, mapping as CsvColumnMapping);
      setResult(r);
      onImported();
    } catch (err) {
      setError(isApiError(err) ? err.problem.title : "Couldn't import that file.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border border-rule bg-paper-raised p-5">
      <div className="flex flex-col gap-4">
        <div>
          <label className="text-xs font-medium uppercase tracking-wider text-ink-soft">
            Broker CSV export
          </label>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={onFileChange}
            className="mt-1.5 block text-sm"
          />
        </div>

        {headers.length > 0 && (
          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wider text-ink-soft">
              Match columns
            </p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {[...REQUIRED_FIELDS, ...OPTIONAL_FIELDS].map((field) => (
                <div key={field} className="flex flex-col gap-1">
                  <label className="text-xs text-ink-soft">
                    {field}
                    {OPTIONAL_FIELDS.includes(field) ? " (optional)" : ""}
                  </label>
                  <select
                    className="rounded-[4px] border border-rule bg-paper px-2 py-1.5 text-sm"
                    value={mapping[field] ?? ""}
                    onChange={(e) => setMapping({ ...mapping, [field]: e.target.value || undefined })}
                  >
                    <option value="">— none —</option>
                    {headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && <p className="text-sm text-loss">{error}</p>}

        {preview && (
          <div className="border border-rule bg-paper p-3 text-sm">
            <p>
              <strong className="font-mono">{preview.validRows}</strong> of{" "}
              <strong className="font-mono">{preview.totalRows}</strong> rows look valid
              {preview.invalidRows > 0 && (
                <span className="text-loss"> ({preview.invalidRows} would be skipped)</span>
              )}
              .
            </p>
          </div>
        )}

        {result && (
          <p className="text-sm text-profit">
            Imported {result.imported} trades ({result.skippedDuplicates} duplicates,{" "}
            {result.failed} failed skipped).
          </p>
        )}

        <div className="flex gap-3">
          <Button type="button" variant="secondary" disabled={!mappingComplete || busy} onClick={onPreview}>
            Preview
          </Button>
          <Button type="button" disabled={!preview || busy} onClick={onCommit}>
            {busy ? "Importing…" : "Import trades"}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
