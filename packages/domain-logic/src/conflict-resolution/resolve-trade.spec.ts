import { ExistingTradeForMatch, IncomingBrokerTrade, resolveBatch, resolveIncomingTrade } from "./resolve-trade";

function makeIncoming(overrides: Partial<IncomingBrokerTrade> = {}): IncomingBrokerTrade {
  return {
    externalTradeId: "kite-ext-1",
    symbol: "INFY",
    segment: "EQUITY_DELIVERY",
    side: "BUY",
    quantity: 10,
    price: 1500,
    tradedAt: "2026-03-14T09:15:23.000Z",
    ...overrides,
  };
}

function makeExisting(overrides: Partial<ExistingTradeForMatch> = {}): ExistingTradeForMatch {
  return {
    id: "existing-1",
    symbol: "INFY",
    segment: "EQUITY_DELIVERY",
    side: "BUY",
    quantity: 10,
    price: 1500,
    tradedAt: "2026-03-14T09:00:00.000Z",
    source: "MANUAL",
    externalTradeId: null,
    ...overrides,
  };
}

describe("resolveIncomingTrade", () => {
  it("skips a trade already synced by externalTradeId", () => {
    const existing = makeExisting({ id: "e1", externalTradeId: "kite-ext-1", source: "BROKER_SYNC" });
    const result = resolveIncomingTrade(makeIncoming(), [existing]);
    expect(result).toEqual({ action: "SKIP_ALREADY_SYNCED", existingTradeId: "e1" });
  });

  it("claims a matching manual trade instead of inserting a duplicate", () => {
    const existing = makeExisting({ id: "e1", source: "MANUAL" });
    const result = resolveIncomingTrade(makeIncoming(), [existing]);
    expect(result).toEqual({ action: "CLAIM_MANUAL_TRADE", existingTradeId: "e1" });
  });

  it("claims a matching CSV_IMPORT trade the same way as MANUAL", () => {
    const existing = makeExisting({ id: "e1", source: "CSV_IMPORT" });
    const result = resolveIncomingTrade(makeIncoming(), [existing]);
    expect(result).toEqual({ action: "CLAIM_MANUAL_TRADE", existingTradeId: "e1" });
  });

  it("matches across different times on the same calendar day", () => {
    const existing = makeExisting({ id: "e1", tradedAt: "2026-03-14T23:59:00.000Z" });
    const incoming = makeIncoming({ tradedAt: "2026-03-14T00:00:01.000Z" });
    expect(resolveIncomingTrade(incoming, [existing]).action).toBe("CLAIM_MANUAL_TRADE");
  });

  it("does not match across a day boundary", () => {
    const existing = makeExisting({ id: "e1", tradedAt: "2026-03-13T23:59:00.000Z" });
    const incoming = makeIncoming({ tradedAt: "2026-03-14T00:00:01.000Z" });
    expect(resolveIncomingTrade(incoming, [existing]).action).toBe("INSERT_NEW");
  });

  it("does not match on an already broker-sourced trade with a different externalTradeId", () => {
    // Same facts, but this row came from a DIFFERENT broker sync — must
    // not be silently re-claimed/merged.
    const existing = makeExisting({ id: "e1", source: "BROKER_SYNC", externalTradeId: "some-other-id" });
    const result = resolveIncomingTrade(makeIncoming(), [existing]);
    expect(result).toEqual({ action: "INSERT_NEW" });
  });

  it.each([
    ["quantity", { quantity: 11 }],
    ["price", { price: 1501 }],
    ["side", { side: "SELL" as const }],
    ["segment", { segment: "EQUITY_INTRADAY" as const }],
    ["symbol", { symbol: "TCS" }],
  ])("does not match when %s differs", (_field, override) => {
    const existing = makeExisting({ id: "e1", ...override });
    expect(resolveIncomingTrade(makeIncoming(), [existing]).action).toBe("INSERT_NEW");
  });

  it("inserts new when there is no candidate at all", () => {
    expect(resolveIncomingTrade(makeIncoming(), []).action).toBe("INSERT_NEW");
  });
});

describe("resolveBatch", () => {
  it("does not let two incoming trades both claim the same manual row", () => {
    const existing = makeExisting({ id: "e1" });
    const incoming = [
      makeIncoming({ externalTradeId: "kite-1" }),
      makeIncoming({ externalTradeId: "kite-2" }), // identical facts, different broker trade id
    ];
    const results = resolveBatch(incoming, [existing]);

    expect(results[0].resolution).toEqual({ action: "CLAIM_MANUAL_TRADE", existingTradeId: "e1" });
    // The second incoming trade, with the SAME facts, must fall through
    // to INSERT_NEW once e1 has already been claimed — not double-claim it.
    expect(results[1].resolution).toEqual({ action: "INSERT_NEW" });
  });

  it("does not let a claim and a skip both target the same row incorrectly across a batch", () => {
    const existing = makeExisting({ id: "e1", source: "BROKER_SYNC", externalTradeId: "kite-1" });
    const incoming = [makeIncoming({ externalTradeId: "kite-1" }), makeIncoming({ externalTradeId: "kite-1" })];
    const results = resolveBatch(incoming, [existing]);

    expect(results[0].resolution).toEqual({ action: "SKIP_ALREADY_SYNCED", existingTradeId: "e1" });
    // Once "consumed" by the first resolution, e1 shouldn't be matched
    // again for the (duplicate, malformed) second incoming record.
    expect(results[1].resolution).toEqual({ action: "INSERT_NEW" });
  });

  it("processes an empty batch without error", () => {
    expect(resolveBatch([], [makeExisting()])).toEqual([]);
  });
});
