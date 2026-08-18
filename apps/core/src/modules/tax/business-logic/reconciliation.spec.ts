import { ContractNoteEntryForMatch, reconcileBatch, reconcileContractNoteEntry, TradeForReconciliation } from "./reconciliation";

function makeEntry(overrides: Partial<ContractNoteEntryForMatch> = {}): ContractNoteEntryForMatch {
  return { id: "entry-1", tradeDate: "2026-03-14", symbol: "INFY", side: "BUY", quantity: 10, price: 1500, fees: 12, ...overrides };
}

function makeTrade(overrides: Partial<TradeForReconciliation> = {}): TradeForReconciliation {
  return { id: "trade-1", symbol: "INFY", side: "BUY", quantity: 10, price: 1500, fees: 12, tradedAt: "2026-03-14T09:15:00.000Z", ...overrides };
}

describe("reconcileContractNoteEntry", () => {
  it("matches cleanly when everything agrees", () => {
    const result = reconcileContractNoteEntry(makeEntry(), [makeTrade()]);
    expect(result).toEqual({ status: "MATCHED", contractNoteEntryId: "entry-1", tradeId: "trade-1" });
  });

  it("is unmatched when no trade exists on that day/symbol/side at all", () => {
    const result = reconcileContractNoteEntry(makeEntry(), []);
    expect(result).toEqual({ status: "UNMATCHED", contractNoteEntryId: "entry-1" });
  });

  it("does not match a trade on a different day", () => {
    const trade = makeTrade({ tradedAt: "2026-03-15T09:15:00.000Z" });
    expect(reconcileContractNoteEntry(makeEntry(), [trade]).status).toBe("UNMATCHED");
  });

  it("does not match a trade with a different side", () => {
    const trade = makeTrade({ side: "SELL" });
    expect(reconcileContractNoteEntry(makeEntry(), [trade]).status).toBe("UNMATCHED");
  });

  it("flags a quantity discrepancy", () => {
    const trade = makeTrade({ quantity: 8 });
    const result = reconcileContractNoteEntry(makeEntry(), [trade]);
    expect(result.status).toBe("DISCREPANCY");
    if (result.status === "DISCREPANCY") {
      expect(result.discrepancies).toEqual([{ field: "quantity", contractNoteValue: 10, tradeValue: 8 }]);
    }
  });

  it("flags a price discrepancy beyond tolerance", () => {
    const trade = makeTrade({ price: 1510 });
    const result = reconcileContractNoteEntry(makeEntry(), [trade]);
    expect(result.status).toBe("DISCREPANCY");
    if (result.status === "DISCREPANCY") {
      expect(result.discrepancies[0].field).toBe("price");
    }
  });

  it("does not flag a sub-cent price difference as a discrepancy", () => {
    const trade = makeTrade({ price: 1500.005 });
    const result = reconcileContractNoteEntry(makeEntry({ price: 1500 }), [trade]);
    expect(result.status).toBe("MATCHED");
  });

  it("flags multiple discrepancies at once when several fields disagree", () => {
    const trade = makeTrade({ quantity: 8, price: 1510, fees: 20 });
    const result = reconcileContractNoteEntry(makeEntry(), [trade]);
    expect(result.status).toBe("DISCREPANCY");
    if (result.status === "DISCREPANCY") {
      expect(result.discrepancies).toHaveLength(3);
    }
  });
});

describe("reconcileBatch", () => {
  it("does not let two contract note entries both match the same trade", () => {
    const trade = makeTrade({ id: "t1" });
    const entries = [makeEntry({ id: "e1" }), makeEntry({ id: "e2" })]; // identical facts
    const results = reconcileBatch(entries, [trade]);

    expect(results[0]).toMatchObject({ status: "MATCHED", tradeId: "t1" });
    expect(results[1].status).toBe("UNMATCHED"); // t1 already claimed by e1
  });

  it("matches each entry to a distinct trade when both exist", () => {
    const trades = [
      makeTrade({ id: "t1", quantity: 10 }),
      makeTrade({ id: "t2", quantity: 5 }),
    ];
    const entries = [makeEntry({ id: "e1", quantity: 10 }), makeEntry({ id: "e2", quantity: 5 })];
    const results = reconcileBatch(entries, trades);
    expect(results[0]).toMatchObject({ status: "MATCHED", tradeId: "t1" });
    expect(results[1]).toMatchObject({ status: "MATCHED", tradeId: "t2" });
  });
});
