// See identity.service.spec.ts's top-of-file comment for why these
// module paths are mocked rather than imported for real.
jest.mock("../../common/prisma.service", () => ({ PrismaService: class {} }));
jest.mock("../../common/outbox/outbox.service", () => ({ OutboxService: class {} }));

import { TaxService } from "./tax.service";
import { OutboxService } from "../../common/outbox/outbox.service";
import { PrismaService } from "../../common/prisma.service";

describe("TaxService.createRuleset", () => {
  let prisma: any;
  let service: TaxService;

  beforeEach(() => {
    prisma = new PrismaService();
    prisma.taxRuleset = { findFirst: jest.fn(), create: jest.fn() };
    service = new TaxService(prisma, new (OutboxService as any)());
  });

  const baseDto = {
    assessmentYear: "2026-27",
    stcgRatePct: 20,
    ltcgRatePct: 12.5,
    ltcgExemptionThreshold: 125000,
    taxAuditTurnoverThreshold: 10000000,
  };

  it("creates version 1 when no ruleset exists yet for the assessment year", async () => {
    prisma.taxRuleset.findFirst.mockResolvedValue(null);
    prisma.taxRuleset.create.mockImplementation(async ({ data }: any) => data);

    const result = await service.createRuleset(baseDto);

    expect(prisma.taxRuleset.findFirst).toHaveBeenCalledWith({
      where: { assessmentYear: "2026-27" },
      orderBy: { version: "desc" },
    });
    expect(result.version).toBe(1);
  });

  it("auto-increments the version rather than requiring the caller to know the current one — a correction posts as a new highest version", async () => {
    prisma.taxRuleset.findFirst.mockResolvedValue({ version: 3 });
    prisma.taxRuleset.create.mockImplementation(async ({ data }: any) => data);

    const result = await service.createRuleset(baseDto);

    expect(result.version).toBe(4);
  });

  it("defaults equityHoldingPeriodMonths to 12 when not supplied", async () => {
    prisma.taxRuleset.findFirst.mockResolvedValue(null);
    let capturedData: any;
    prisma.taxRuleset.create.mockImplementation(async ({ data }: any) => {
      capturedData = data;
      return data;
    });

    await service.createRuleset(baseDto);

    expect(capturedData.equityHoldingPeriodMonths).toBe(12);
  });

  it("respects an explicit equityHoldingPeriodMonths override", async () => {
    prisma.taxRuleset.findFirst.mockResolvedValue(null);
    let capturedData: any;
    prisma.taxRuleset.create.mockImplementation(async ({ data }: any) => {
      capturedData = data;
      return data;
    });

    await service.createRuleset({ ...baseDto, equityHoldingPeriodMonths: 24 });

    expect(capturedData.equityHoldingPeriodMonths).toBe(24);
  });

  it("scopes the version lookup to the assessment year — a new AY always starts at version 1 regardless of other years' history", async () => {
    // findFirst is itself scoped by `where: { assessmentYear }` (asserted
    // above); this test just confirms createRuleset doesn't add its own
    // extra filtering that would defeat that scoping.
    prisma.taxRuleset.findFirst.mockResolvedValue(null);
    prisma.taxRuleset.create.mockImplementation(async ({ data }: any) => data);

    const result = await service.createRuleset({ ...baseDto, assessmentYear: "2030-31" });

    expect(prisma.taxRuleset.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { assessmentYear: "2030-31" } }),
    );
    expect(result.version).toBe(1);
  });
});

describe("TaxService.listRulesets", () => {
  it("orders by assessment year then version, both descending — most current/most corrected first", async () => {
    const prisma: any = new PrismaService();
    prisma.taxRuleset = { findMany: jest.fn().mockResolvedValue([]) };
    const service = new TaxService(prisma, new (OutboxService as any)());

    await service.listRulesets();

    expect(prisma.taxRuleset.findMany).toHaveBeenCalledWith({
      orderBy: [{ assessmentYear: "desc" }, { version: "desc" }],
    });
  });
});

describe("TaxService.listLossCarryforwards", () => {
  it("only shows still-usable (remainingAmount > 0) balances, ordered by type then vintage", async () => {
    const prisma: any = new PrismaService();
    prisma.taxLossCarryforward = { findMany: jest.fn().mockResolvedValue([]) };
    const service = new TaxService(prisma, new (OutboxService as any)());

    await service.listLossCarryforwards("user-1");

    expect(prisma.taxLossCarryforward.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", remainingAmount: { gt: 0 } },
      orderBy: [{ lossType: "asc" }, { incurredAssessmentYear: "asc" }],
    });
  });
});

describe("TaxService.generateReport — loss set-off and carryforward", () => {
  let prisma: any;
  let service: TaxService;

  const RULESET = {
    id: "ruleset-1",
    assessmentYear: "2026-27",
    equityHoldingPeriodMonths: 12,
    taxAuditTurnoverThreshold: 10_000_000,
    stcgRatePct: 20,
    ltcgRatePct: 12.5,
    ltcgExemptionThreshold: 125_000,
  };

  // Within FY 2025-26 (AY 2026-27) — see assessmentYearToFinancialYearRange.
  const inFyDate = new Date("2025-06-15T04:30:00.000Z"); // realistic NSE market hours

  function intradayTrade(overrides: Record<string, unknown> = {}) {
    return {
      id: "t-" + Math.random(),
      userId: "user-1",
      symbol: "TCS",
      segment: "EQUITY_INTRADAY",
      side: "BUY",
      quantity: 10,
      price: 100,
      fees: 0,
      tradedAt: inFyDate,
      source: "MANUAL",
      externalTradeId: null,
      brokerConnectionId: null,
      notes: null,
      tags: [],
      createdAt: inFyDate,
      updatedAt: inFyDate,
      ...overrides,
    };
  }

  beforeEach(() => {
    prisma = new PrismaService();
    prisma.taxRuleset = { findFirst: jest.fn().mockResolvedValue(RULESET) };
    prisma.trade = { findMany: jest.fn().mockResolvedValue([]) };
    prisma.taxLossCarryforward = { findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), create: jest.fn() };
    prisma.taxReport = { create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: "report-1", ...data })) };
    prisma.$transaction = jest.fn().mockImplementation(async (fn: any) => fn(prisma));

    service = new TaxService(prisma, { publish: jest.fn() } as any);
  });

  it("with no trades and no carryforwards, generates a plain zero report and touches no carryforward table", async () => {
    const report = await service.generateReport("user-1", "2026-27");

    expect(report.speculativeIncome).toBe(0);
    expect(prisma.taxLossCarryforward.update).not.toHaveBeenCalled();
    expect(prisma.taxLossCarryforward.create).not.toHaveBeenCalled();

    const stored = prisma.taxReport.create.mock.calls[0][0].data.reportData;
    expect(stored.afterSetOff).toBeUndefined();
    expect(stored.lossSetOff).toBeUndefined();
  });

  it("a net loss this year with no offsetting gain creates a new carryforward row, linked to the report", async () => {
    prisma.trade.findMany.mockResolvedValue([
      intradayTrade({ side: "BUY", price: 100 }),
      intradayTrade({ side: "SELL", price: 90 }), // -100 speculative loss
    ]);

    await service.generateReport("user-1", "2026-27");

    expect(prisma.taxLossCarryforward.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        lossType: "SPECULATIVE",
        incurredAssessmentYear: "2026-27",
        originalAmount: 100,
        remainingAmount: 100,
        sourceReportId: "report-1",
      }),
    });
  });

  it("consumes an existing carryforward against this year's gain in the same head, reducing the report's estimated tax", async () => {
    prisma.trade.findMany.mockResolvedValue([
      intradayTrade({ side: "BUY", price: 100 }),
      intradayTrade({ side: "SELL", price: 150 }), // +500 speculative gain
    ]);
    prisma.taxLossCarryforward.findMany.mockResolvedValue([
      { id: "cf-1", lossType: "SPECULATIVE", remainingAmount: 200, incurredAssessmentYear: "2025-26" },
    ]);

    await service.generateReport("user-1", "2026-27");

    expect(prisma.taxLossCarryforward.update).toHaveBeenCalledWith({
      where: { id: "cf-1" },
      data: { remainingAmount: { decrement: 200 } },
    });

    const stored = prisma.taxReport.create.mock.calls[0][0].data.reportData;
    expect(stored.afterSetOff.speculativeIncome).toBe(300); // 500 - 200
    expect(stored.lossSetOff.consumedCarryforwards).toEqual([
      { carryforwardId: "cf-1", lossType: "SPECULATIVE", incurredAssessmentYear: "2025-26", consumedAmount: 200 },
    ]);
  });

  it("does not query for carryforwards that are already fully exhausted (remainingAmount 0) — Prisma's own where clause filters them, not app logic re-filtering", async () => {
    await service.generateReport("user-1", "2026-27");

    expect(prisma.taxLossCarryforward.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", remainingAmount: { gt: 0 } },
    });
  });

  it("still surfaces afterSetOff for a same-year cross-head set-off even with zero carryforward activity", async () => {
    // STCL this year, offset against LTCG this year — no carryforward
    // rows involved at all, but the adjusted figures still differ from
    // the raw ones and must be surfaced (see this method's own
    // `setOffChangedAnything` comment for why this check isn't just
    // "were any carryforwards touched"). Two DIFFERENT symbols so FIFO
    // matching (grouped by symbol|segment — see matchClosedPositions)
    // can't cross-match lots between the two intended position pairs.
    prisma.trade.findMany.mockResolvedValue([
      // Short-term loss: bought and sold within the holding period, at a loss.
      intradayTrade({
        symbol: "TCS",
        segment: "EQUITY_DELIVERY",
        side: "BUY",
        price: 1000,
        tradedAt: new Date("2025-05-01T04:30:00.000Z"),
      }),
      intradayTrade({
        symbol: "TCS",
        segment: "EQUITY_DELIVERY",
        side: "SELL",
        price: 900,
        tradedAt: new Date("2025-05-10T04:30:00.000Z"),
      }),
      // Long-term gain: held for well over the ruleset's 12-month holding period.
      intradayTrade({
        symbol: "INFY",
        segment: "EQUITY_DELIVERY",
        side: "BUY",
        price: 500,
        quantity: 5,
        tradedAt: new Date("2024-01-01T04:30:00.000Z"),
      }),
      intradayTrade({
        symbol: "INFY",
        segment: "EQUITY_DELIVERY",
        side: "SELL",
        price: 700,
        quantity: 5,
        tradedAt: new Date("2025-06-01T04:30:00.000Z"),
      }),
    ]);

    await service.generateReport("user-1", "2026-27");

    const stored = prisma.taxReport.create.mock.calls[0][0].data.reportData;
    expect(stored.shortTermCapitalGains).toBe(-1000); // raw, unchanged: (900-1000)*10
    expect(stored.longTermCapitalGains).toBe(1000); // raw, unchanged: (700-500)*5
    expect(stored.afterSetOff).toBeDefined();
    expect(stored.afterSetOff.shortTermCapitalGains).toBe(0);
    expect(stored.afterSetOff.longTermCapitalGains).toBe(0); // 1000 LTCG - 1000 STCL absorbed
    expect(stored.lossSetOff.consumedCarryforwards).toEqual([]); // nothing from the ledger — purely same-year
  });

  it("persisting the new report and updating/creating carryforward rows all happen inside the same $transaction", async () => {
    prisma.trade.findMany.mockResolvedValue([
      intradayTrade({ side: "BUY", price: 100 }),
      intradayTrade({ side: "SELL", price: 90 }),
    ]);

    await service.generateReport("user-1", "2026-27");

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
