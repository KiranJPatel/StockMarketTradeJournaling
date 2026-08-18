import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Trade } from "@stock-journal/shared";
import { OutboxService } from "../../common/outbox/outbox.service";
import { PrismaService } from "../../common/prisma.service";
import { matchClosedPositions } from "../analytics/business-logic/pnl";
import { assessmentYearToFinancialYearRange } from "./business-logic/assessment-year";
import { applySetOffAndCarryforward, CarriedForwardLoss, LossType } from "./business-logic/loss-carryforward";
import {
  ContractNoteEntryForMatch,
  reconcileBatch,
  TradeForReconciliation,
} from "./business-logic/reconciliation";
import { renderTaxReportCsv } from "./business-logic/report-export";
import { renderTaxReportPdf } from "./business-logic/report-pdf";
import { computeCapitalGainsTax, computeTaxReport, TaxReportComputation } from "./business-logic/tax-computation";
import { CreateContractNoteEntryDto, CreateTaxRulesetDto } from "./dto/tax.dto";

@Injectable()
export class TaxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
  ) {}

  /** Generates a NEW immutable report row every time — regenerating for
   * the same assessment year does not update a prior report, it adds
   * another one, so historically-viewed report IDs never change out
   * from under someone (see TaxReport's schema doc).
   *
   * Also applies loss set-off/carryforward (see business-logic/
   * loss-carryforward.ts): fetches this user's still-usable prior-year
   * losses, applies same-year cross-head set-off THEN available
   * carryforward against this year's gains, and persists both the
   * consumption of existing carryforward rows and any new unabsorbed
   * loss as a fresh carryforward row — all in the SAME transaction as
   * creating the report itself, so the two can never drift apart (a
   * report claiming a certain carryforward was applied, with the
   * ledger not actually reflecting that consumption, would be a real
   * correctness bug given these are real financial records).
   */
  async generateReport(userId: string, assessmentYear: string) {
    const ruleset = await this.prisma.taxRuleset.findFirst({
      where: { assessmentYear },
      orderBy: { version: "desc" },
    });
    if (!ruleset) {
      throw new NotFoundException(
        `No tax ruleset configured for assessment year ${assessmentYear} yet.`,
      );
    }

    const { from, to } = assessmentYearToFinancialYearRange(assessmentYear);

    const trades = await this.prisma.trade.findMany({ where: { userId }, orderBy: { tradedAt: "asc" } });
    const sharedTrades: Trade[] = trades.map((t) => this.toSharedTrade(t));
    const allClosedPositions = matchClosedPositions(sharedTrades);
    const positionsInFy = allClosedPositions.filter((p) => {
      const exit = new Date(p.exitDate).getTime();
      return exit >= from.getTime() && exit <= to.getTime();
    });

    const rulesetParams = {
      holdingPeriodMonths: ruleset.equityHoldingPeriodMonths,
      auditTurnoverThreshold: Number(ruleset.taxAuditTurnoverThreshold),
      stcgRatePct: Number(ruleset.stcgRatePct),
      ltcgRatePct: Number(ruleset.ltcgRatePct),
      ltcgExemptionThreshold: Number(ruleset.ltcgExemptionThreshold),
    };
    const computation = computeTaxReport(positionsInFy, rulesetParams);

    const existingCarryforwards = await this.prisma.taxLossCarryforward.findMany({
      where: { userId, remainingAmount: { gt: 0 } },
    });
    const carryforwardInputs: CarriedForwardLoss[] = existingCarryforwards.map((cf) => ({
      id: cf.id,
      lossType: cf.lossType,
      remainingAmount: Number(cf.remainingAmount),
      incurredAssessmentYear: cf.incurredAssessmentYear,
    }));

    const setOff = applySetOffAndCarryforward(
      {
        speculativeIncome: computation.speculativeIncome,
        nonSpeculativeIncome: computation.nonSpeculativeIncome,
        shortTermCapitalGains: computation.shortTermCapitalGains,
        longTermCapitalGains: computation.longTermCapitalGains,
      },
      carryforwardInputs,
      assessmentYear,
    );

    const rawHeads = {
      speculativeIncome: computation.speculativeIncome,
      nonSpeculativeIncome: computation.nonSpeculativeIncome,
      shortTermCapitalGains: computation.shortTermCapitalGains,
      longTermCapitalGains: computation.longTermCapitalGains,
    };
    // Not just "was a carryforward consumed or created" — a SAME-year
    // cross-head set-off (e.g. this year's STCL absorbed into this
    // year's LTCG) changes the adjusted figures too, even when no
    // carryforward record exists at all yet. computeTaxReport/
    // computeCapitalGainsTax on their own never did that same-year
    // netting (they compute tax on shortTermCapitalGains/
    // longTermCapitalGains independently) — comparing against the raw
    // heads directly, rather than only checking the carryforward arrays,
    // is what catches that case too.
    const setOffChangedAnything =
      setOff.adjusted.speculativeIncome !== rawHeads.speculativeIncome ||
      setOff.adjusted.nonSpeculativeIncome !== rawHeads.nonSpeculativeIncome ||
      setOff.adjusted.shortTermCapitalGains !== rawHeads.shortTermCapitalGains ||
      setOff.adjusted.longTermCapitalGains !== rawHeads.longTermCapitalGains;

    if (setOffChangedAnything) {
      const adjustedTax = computeCapitalGainsTax(
        setOff.adjusted.shortTermCapitalGains,
        setOff.adjusted.longTermCapitalGains,
        rulesetParams,
      );
      computation.afterSetOff = {
        speculativeIncome: setOff.adjusted.speculativeIncome,
        nonSpeculativeIncome: setOff.adjusted.nonSpeculativeIncome,
        shortTermCapitalGains: setOff.adjusted.shortTermCapitalGains,
        longTermCapitalGains: setOff.adjusted.longTermCapitalGains,
        estimatedStcgTax: adjustedTax.estimatedStcgTax,
        estimatedLtcgTax: adjustedTax.estimatedLtcgTax,
      };
      computation.lossSetOff = {
        consumedCarryforwards: setOff.consumedCarryforwards.map((c) => {
          const source = existingCarryforwards.find((cf) => cf.id === c.carryforwardId)!;
          return {
            carryforwardId: c.carryforwardId,
            lossType: source.lossType,
            incurredAssessmentYear: source.incurredAssessmentYear,
            consumedAmount: c.consumedAmount,
          };
        }),
        newCarryforwards: setOff.newCarryforwards.map((nc) => ({ lossType: nc.lossType, amount: nc.amount })),
      };
    }

    const report = await this.prisma.$transaction(async (tx) => {
      const created = await tx.taxReport.create({
        data: {
          userId,
          assessmentYear,
          taxRulesetId: ruleset.id,
          status: "READY",
          speculativeIncome: computation.speculativeIncome,
          nonSpeculativeIncome: computation.nonSpeculativeIncome,
          shortTermCapitalGains: computation.shortTermCapitalGains,
          longTermCapitalGains: computation.longTermCapitalGains,
          fnoTurnover: computation.fnoTurnover,
          auditApplicable: computation.auditApplicable,
          reportData: computation as unknown as object,
          generatedAt: new Date(),
        },
      });

      for (const consumed of setOff.consumedCarryforwards) {
        await tx.taxLossCarryforward.update({
          where: { id: consumed.carryforwardId },
          data: { remainingAmount: { decrement: consumed.consumedAmount } },
        });
      }

      for (const fresh of setOff.newCarryforwards) {
        await tx.taxLossCarryforward.create({
          data: {
            userId,
            lossType: fresh.lossType as LossType,
            incurredAssessmentYear: assessmentYear,
            originalAmount: fresh.amount,
            remainingAmount: fresh.amount,
            sourceReportId: created.id,
          },
        });
      }

      return created;
    });

    await this.outbox.publish("tax_report.generated", {
      userId,
      reportId: report.id,
      assessmentYear,
    });

    return report;
  }

  async listReports(userId: string) {
    return this.prisma.taxReport.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  }

  async getReport(userId: string, reportId: string) {
    const report = await this.getOwnedReport(userId, reportId);
    return report;
  }

  async exportCsv(userId: string, reportId: string): Promise<string> {
    const report = await this.getOwnedReport(userId, reportId);
    const computation = report.reportData as unknown as TaxReportComputation;
    return renderTaxReportCsv(computation, {
      assessmentYear: report.assessmentYear,
      generatedAt: report.generatedAt?.toISOString() ?? report.createdAt.toISOString(),
    });
  }

  async exportPdf(userId: string, reportId: string): Promise<Buffer> {
    const report = await this.getOwnedReport(userId, reportId);
    const computation = report.reportData as unknown as TaxReportComputation;
    return renderTaxReportPdf(computation, {
      assessmentYear: report.assessmentYear,
      generatedAt: report.generatedAt?.toISOString() ?? report.createdAt.toISOString(),
    });
  }

  async addContractNoteEntry(userId: string, dto: CreateContractNoteEntryDto) {
    return this.prisma.contractNoteEntry.create({
      data: {
        userId,
        tradeDate: new Date(dto.tradeDate),
        symbol: dto.symbol.toUpperCase(),
        side: dto.side,
        quantity: dto.quantity,
        price: dto.price,
        fees: dto.fees ?? 0,
      },
    });
  }

  /** Reconciles every PENDING contract note entry for this user against
   * their recorded trades, updating matchStatus/matchedTradeId/
   * discrepancyDetails per domain-logic's resolveBatch-equivalent
   * pattern (packages/domain-logic/conflict-resolution — this module's
   * reconcileBatch is the same "process a batch without double-claiming
   * a candidate" contract, applied to contract notes instead of broker
   * sync). */
  async reconcile(userId: string): Promise<{ matched: number; discrepancies: number; unmatched: number }> {
    const pendingEntries = await this.prisma.contractNoteEntry.findMany({
      where: { userId, matchStatus: "PENDING" },
    });
    if (pendingEntries.length === 0) return { matched: 0, discrepancies: 0, unmatched: 0 };

    const dates = pendingEntries.map((e) => e.tradeDate.getTime());
    const candidateTrades = await this.prisma.trade.findMany({
      where: {
        userId,
        tradedAt: { gte: new Date(Math.min(...dates)), lte: new Date(Math.max(...dates) + 86_400_000) },
      },
    });

    const entriesForMatch: ContractNoteEntryForMatch[] = pendingEntries.map((e) => ({
      id: e.id,
      tradeDate: e.tradeDate.toISOString().slice(0, 10),
      symbol: e.symbol,
      side: e.side,
      quantity: Number(e.quantity),
      price: Number(e.price),
      fees: Number(e.fees),
    }));
    const tradesForMatch: TradeForReconciliation[] = candidateTrades.map((t) => ({
      id: t.id,
      symbol: t.symbol,
      side: t.side,
      quantity: Number(t.quantity),
      price: Number(t.price),
      fees: Number(t.fees),
      tradedAt: t.tradedAt.toISOString(),
    }));

    const results = reconcileBatch(entriesForMatch, tradesForMatch);

    let matched = 0;
    let discrepancies = 0;
    let unmatched = 0;

    for (const result of results) {
      if (result.status === "MATCHED") {
        matched += 1;
        await this.prisma.contractNoteEntry.update({
          where: { id: result.contractNoteEntryId },
          data: { matchStatus: "MATCHED", matchedTradeId: result.tradeId },
        });
      } else if (result.status === "DISCREPANCY") {
        discrepancies += 1;
        await this.prisma.contractNoteEntry.update({
          where: { id: result.contractNoteEntryId },
          data: {
            matchStatus: "DISCREPANCY",
            matchedTradeId: result.tradeId,
            discrepancyDetails: result.discrepancies as unknown as object,
          },
        });
      } else {
        unmatched += 1;
        await this.prisma.contractNoteEntry.update({
          where: { id: result.contractNoteEntryId },
          data: { matchStatus: "UNMATCHED" },
        });
      }
    }

    return { matched, discrepancies, unmatched };
  }

  async listContractNoteEntries(userId: string) {
    return this.prisma.contractNoteEntry.findMany({ where: { userId }, orderBy: { tradeDate: "desc" } });
  }

  /** Read-only visibility into a user's own loss-carryforward ledger —
   * otherwise the whole mechanism (see loss-carryforward.ts) is
   * invisible via the API, discoverable only by noticing a report's
   * `lossSetOff`/`afterSetOff` fields after the fact. Only
   * still-usable balances (remainingAmount > 0) are shown — a fully
   * consumed or expired loss has nothing left to inform a decision
   * about. */
  async listLossCarryforwards(userId: string) {
    return this.prisma.taxLossCarryforward.findMany({
      where: { userId, remainingAmount: { gt: 0 } },
      orderBy: [{ lossType: "asc" }, { incurredAssessmentYear: "asc" }],
    });
  }

  /** Any authenticated user can read the available rulesets (this is
   * what previously had NO way to be discovered short of a DB query —
   * generateReport would just 404 with no indication of what assessment
   * years actually have a ruleset configured). */
  async listRulesets() {
    return this.prisma.taxRuleset.findMany({ orderBy: [{ assessmentYear: "desc" }, { version: "desc" }] });
  }

  /**
   * Admin-only (RolesGuard on the controller). Auto-increments `version`
   * for the given assessmentYear rather than accepting it as input — an
   * admin fixing a mistake (e.g. wrong LTCG rate) posts a corrected
   * ruleset for the same AY and this becomes the new highest version,
   * which is what generateReport's `orderBy: { version: "desc" }` picks
   * up for any report generated from this point forward. Existing
   * TaxReport rows keep pointing at whichever version was current when
   * THEY were generated (see TaxReport.taxRulesetId) — a ruleset
   * correction never silently rewrites a report someone already looked
   * at, they'd need to explicitly regenerate.
   */
  async createRuleset(dto: CreateTaxRulesetDto) {
    const latest = await this.prisma.taxRuleset.findFirst({
      where: { assessmentYear: dto.assessmentYear },
      orderBy: { version: "desc" },
    });

    return this.prisma.taxRuleset.create({
      data: {
        assessmentYear: dto.assessmentYear,
        version: (latest?.version ?? 0) + 1,
        stcgRatePct: dto.stcgRatePct,
        ltcgRatePct: dto.ltcgRatePct,
        ltcgExemptionThreshold: dto.ltcgExemptionThreshold,
        equityHoldingPeriodMonths: dto.equityHoldingPeriodMonths ?? 12,
        taxAuditTurnoverThreshold: dto.taxAuditTurnoverThreshold,
        notes: dto.notes,
      },
    });
  }

  private async getOwnedReport(userId: string, reportId: string) {
    const report = await this.prisma.taxReport.findUnique({ where: { id: reportId } });
    if (!report || report.userId !== userId) {
      throw new NotFoundException("Tax report not found.");
    }
    if (report.status !== "READY") {
      throw new ConflictException(`Report is ${report.status.toLowerCase()}, not ready yet.`);
    }
    return report;
  }

  private toSharedTrade(t: {
    id: string;
    userId: string;
    symbol: string;
    segment: Trade["segment"];
    side: Trade["side"];
    quantity: unknown;
    price: unknown;
    fees: unknown;
    tradedAt: Date;
    source: Trade["source"];
    externalTradeId: string | null;
    brokerConnectionId: string | null;
    notes: string | null;
    tags: string[];
    createdAt: Date;
    updatedAt: Date;
  }): Trade {
    return {
      id: t.id,
      userId: t.userId,
      symbol: t.symbol,
      segment: t.segment,
      side: t.side,
      quantity: Number(t.quantity),
      price: Number(t.price),
      fees: Number(t.fees),
      tradedAt: t.tradedAt.toISOString(),
      source: t.source,
      externalTradeId: t.externalTradeId,
      brokerConnectionId: t.brokerConnectionId,
      notes: t.notes,
      tags: t.tags,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }
}
