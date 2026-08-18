import { Trade } from "@stock-journal/shared";
import { findMatchingServerTrade } from "./match-trade";

function makeServerTrade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: "trade-1",
    userId: "user-1",
    symbol: "INFY",
    segment: "EQUITY_DELIVERY",
    side: "BUY",
    quantity: 10,
    price: 1500,
    fees: 12,
    tradedAt: "2026-03-14T09:15:00.000Z",
    source: "MANUAL",
    externalTradeId: null,
    brokerConnectionId: null,
    notes: null,
    tags: [],
    createdAt: "2026-03-14T09:15:00.000Z",
    updatedAt: "2026-03-14T09:15:00.000Z",
    ...overrides,
  };
}

describe("findMatchingServerTrade", () => {
  const queued = {
    symbol: "INFY",
    segment: "EQUITY_DELIVERY" as const,
    side: "BUY" as const,
    quantity: 10,
    price: 1500,
    tradedAt: "2026-03-14T10:00:00.000Z", // different exact time, same day
  };

  it("finds a match on the same calendar day regardless of exact time", () => {
    const match = findMatchingServerTrade(queued, [makeServerTrade()]);
    expect(match?.id).toBe("trade-1");
  });

  it("is case-insensitive on symbol (queued symbols get uppercased for comparison)", () => {
    const match = findMatchingServerTrade({ ...queued, symbol: "infy" }, [makeServerTrade()]);
    expect(match?.id).toBe("trade-1");
  });

  it("returns null when no server trade matches", () => {
    expect(findMatchingServerTrade(queued, [])).toBeNull();
  });

  it("does not match across a day boundary", () => {
    const serverTrade = makeServerTrade({ tradedAt: "2026-03-15T09:15:00.000Z" });
    expect(findMatchingServerTrade(queued, [serverTrade])).toBeNull();
  });

  it.each([
    ["quantity", { quantity: 11 }],
    ["price", { price: 1501 }],
    ["side", { side: "SELL" as const }],
    ["segment", { segment: "EQUITY_INTRADAY" as const }],
  ])("does not match when %s differs", (_field, override) => {
    const serverTrade = makeServerTrade(override);
    expect(findMatchingServerTrade(queued, [serverTrade])).toBeNull();
  });
});
