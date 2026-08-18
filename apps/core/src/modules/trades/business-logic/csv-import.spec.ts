import {
  buildCsvImportPreview,
  isFuzzyDuplicate,
  mapRowToTradeInput,
  normalizeSegment,
  normalizeSide,
  normalizeTradedAt,
  parseCsvText,
  tradeDedupeKey,
  TradeForFuzzyDedupe,
} from "./csv-import";
import { CsvColumnMapping } from "@stock-journal/shared";

const mapping: CsvColumnMapping = {
  symbol: "Symbol",
  segment: "Segment",
  side: "Side",
  quantity: "Qty",
  price: "Price",
  fees: "Fees",
  tradedAt: "Date",
};

describe("normalizeSegment", () => {
  it("accepts canonical enum values", () => {
    expect(normalizeSegment("EQUITY_DELIVERY")).toBe("EQUITY_DELIVERY");
  });

  it("maps common broker aliases", () => {
    expect(normalizeSegment("CNC")).toBe("EQUITY_DELIVERY");
    expect(normalizeSegment("mis")).toBe("EQUITY_INTRADAY");
    expect(normalizeSegment("Fut")).toBe("FNO_FUTURES");
    expect(normalizeSegment("opt")).toBe("FNO_OPTIONS");
  });

  it("rejects unrecognized values", () => {
    expect(normalizeSegment("commodity")).toBeNull();
  });
});

describe("normalizeSide", () => {
  it("maps BUY/SELL and shorthand", () => {
    expect(normalizeSide("buy")).toBe("BUY");
    expect(normalizeSide("B")).toBe("BUY");
    expect(normalizeSide("SELL")).toBe("SELL");
    expect(normalizeSide("short")).toBe("SELL");
  });

  it("rejects garbage", () => {
    expect(normalizeSide("maybe")).toBeNull();
  });
});

describe("normalizeTradedAt", () => {
  it("parses ISO dates", () => {
    const d = normalizeTradedAt("2026-03-14");
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(2);
    expect(d?.getDate()).toBe(14);
  });

  it("parses DD-MM-YYYY (Indian broker export format)", () => {
    const d = normalizeTradedAt("14-03-2026");
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(2);
    expect(d?.getDate()).toBe(14);
  });

  it("parses DD/MM/YYYY with a time component", () => {
    const d = normalizeTradedAt("05/12/2026 09:15:30");
    expect(d?.getDate()).toBe(5);
    expect(d?.getMonth()).toBe(11);
    expect(d?.getHours()).toBe(9);
    expect(d?.getMinutes()).toBe(15);
  });

  it("rejects an impossible date rather than rolling over the month", () => {
    // 32-03-2026 must not silently become April
    expect(normalizeTradedAt("32-03-2026")).toBeNull();
  });

  it("rejects unparseable garbage", () => {
    expect(normalizeTradedAt("not a date")).toBeNull();
  });
});

describe("mapRowToTradeInput", () => {
  it("parses a fully valid row", () => {
    const { parsed, errors } = mapRowToTradeInput(
      {
        Symbol: "RELIANCE",
        Segment: "CNC",
        Side: "BUY",
        Qty: "10",
        Price: "2500.50",
        Fees: "12.30",
        Date: "14-03-2026",
      },
      mapping,
    );
    expect(errors).toEqual([]);
    expect(parsed).toMatchObject({
      symbol: "RELIANCE",
      segment: "EQUITY_DELIVERY",
      side: "BUY",
      quantity: 10,
      price: 2500.5,
      fees: 12.3,
    });
  });

  it("defaults fees to 0 when the fees column is empty or unmapped", () => {
    const { parsed } = mapRowToTradeInput(
      {
        Symbol: "TCS",
        Segment: "MIS",
        Side: "SELL",
        Qty: "5",
        Price: "3800",
        Date: "2026-03-14",
      },
      { ...mapping, fees: undefined },
    );
    expect(parsed?.fees).toBe(0);
  });

  it("collects every validation error for a fully broken row instead of failing fast", () => {
    const { parsed, errors } = mapRowToTradeInput(
      {
        Symbol: "",
        Segment: "bogus",
        Side: "bogus",
        Qty: "-5",
        Price: "0",
        Date: "not a date",
      },
      mapping,
    );
    expect(parsed).toBeNull();
    expect(errors.length).toBeGreaterThanOrEqual(5);
  });

  it("rejects zero and negative quantity/price", () => {
    const { errors: zeroErrors } = mapRowToTradeInput(
      { Symbol: "X", Segment: "CNC", Side: "BUY", Qty: "0", Price: "10", Date: "2026-01-01" },
      mapping,
    );
    expect(zeroErrors).toContain("quantity must be a positive number");

    const { errors: negErrors } = mapRowToTradeInput(
      { Symbol: "X", Segment: "CNC", Side: "BUY", Qty: "10", Price: "-10", Date: "2026-01-01" },
      mapping,
    );
    expect(negErrors).toContain("price must be a positive number");
  });
});

describe("buildCsvImportPreview", () => {
  it("counts valid/invalid rows and caps the sample size", () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      Symbol: "INFY",
      Segment: "CNC",
      Side: "BUY",
      Qty: String(i + 1),
      Price: "1500",
      Date: "2026-01-01",
    }));
    const preview = buildCsvImportPreview(rows, mapping, 10);
    expect(preview.totalRows).toBe(30);
    expect(preview.validRows).toBe(30);
    expect(preview.invalidRows).toBe(0);
    expect(preview.sample).toHaveLength(10);
  });

  it("flags invalid rows without dropping the batch", () => {
    const rows = [
      { Symbol: "INFY", Segment: "CNC", Side: "BUY", Qty: "10", Price: "1500", Date: "2026-01-01" },
      { Symbol: "", Segment: "CNC", Side: "BUY", Qty: "10", Price: "1500", Date: "2026-01-01" },
    ];
    const preview = buildCsvImportPreview(rows, mapping);
    expect(preview.validRows).toBe(1);
    expect(preview.invalidRows).toBe(1);
  });
});

describe("tradeDedupeKey", () => {
  it("produces identical keys for identical trades", () => {
    const trade = {
      symbol: "INFY",
      segment: "EQUITY_DELIVERY" as const,
      side: "BUY" as const,
      quantity: 10,
      price: 1500,
      tradedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(tradeDedupeKey(trade)).toBe(tradeDedupeKey({ ...trade }));
  });

  it("produces different keys when any field differs", () => {
    const base = {
      symbol: "INFY",
      segment: "EQUITY_DELIVERY" as const,
      side: "BUY" as const,
      quantity: 10,
      price: 1500,
      tradedAt: "2026-01-01T00:00:00.000Z",
    };
    expect(tradeDedupeKey(base)).not.toBe(tradeDedupeKey({ ...base, quantity: 11 }));
  });
});

describe("parseCsvText", () => {
  it("parses a simple CSV with headers", () => {
    const csv = "Symbol,Qty\nRELIANCE,10\nTCS,5";
    const rows = parseCsvText(csv);
    expect(rows).toEqual([
      { Symbol: "RELIANCE", Qty: "10" },
      { Symbol: "TCS", Qty: "5" },
    ]);
  });

  it("strips a UTF-8 BOM if present", () => {
    const csv = "\uFEFFSymbol,Qty\nRELIANCE,10";
    const rows = parseCsvText(csv);
    expect(rows[0].Symbol).toBe("RELIANCE");
  });
});

describe("isFuzzyDuplicate", () => {
  const base: TradeForFuzzyDedupe = {
    symbol: "INFY",
    segment: "EQUITY_DELIVERY",
    side: "BUY",
    quantity: 10,
    price: 1500.65,
    tradedAt: "2026-03-14T09:15:30.000Z",
  };

  it("matches an exact repeat", () => {
    expect(isFuzzyDuplicate(base, { ...base })).toBe(true);
  });

  it("matches when price differs by a small rounding amount, within tolerance", () => {
    // The exact gap this function was added to close: a re-uploaded
    // broker export with the price column rounded differently.
    expect(isFuzzyDuplicate(base, { ...base, price: 1500.6499 })).toBe(true);
    expect(isFuzzyDuplicate(base, { ...base, price: 1500.66 })).toBe(true);
  });

  it("does NOT match when price differs by more than the tolerance", () => {
    expect(isFuzzyDuplicate(base, { ...base, price: 1500.7 })).toBe(false);
    expect(isFuzzyDuplicate(base, { ...base, price: 1501.65 })).toBe(false);
  });

  it("matches same-day trades even when the exact time-of-day differs", () => {
    // Same underlying gap: a CSV export's timestamp column can be
    // date-only or truncated to a different precision than what's
    // already stored, for the exact same fill.
    expect(isFuzzyDuplicate(base, { ...base, tradedAt: "2026-03-14T00:00:00.000Z" })).toBe(true);
    expect(isFuzzyDuplicate(base, { ...base, tradedAt: "2026-03-14T23:59:59.000Z" })).toBe(true);
  });

  it("does NOT match across a calendar-day boundary", () => {
    expect(isFuzzyDuplicate(base, { ...base, tradedAt: "2026-03-15T09:15:30.000Z" })).toBe(false);
    expect(isFuzzyDuplicate(base, { ...base, tradedAt: "2026-03-13T09:15:30.000Z" })).toBe(false);
  });

  it("is case-insensitive on symbol", () => {
    expect(isFuzzyDuplicate(base, { ...base, symbol: "infy" })).toBe(true);
  });

  it("does NOT match when symbol differs", () => {
    expect(isFuzzyDuplicate(base, { ...base, symbol: "TCS" })).toBe(false);
  });

  it("does NOT match when segment differs", () => {
    expect(isFuzzyDuplicate(base, { ...base, segment: "EQUITY_INTRADAY" })).toBe(false);
  });

  it("does NOT match when side differs", () => {
    expect(isFuzzyDuplicate(base, { ...base, side: "SELL" })).toBe(false);
  });

  it("does NOT match when quantity differs, even by one share — quantity has no tolerance", () => {
    expect(isFuzzyDuplicate(base, { ...base, quantity: 11 })).toBe(false);
  });
});
