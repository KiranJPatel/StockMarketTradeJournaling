import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Trade } from "@stock-journal/shared";
import { PrismaService } from "../../common/prisma.service";
import { computeStrategyPnl } from "./business-logic/strategy-pnl";
import { SuggestableTrade, suggestStrategies } from "./business-logic/strategy-suggestion";
import { AttachLegDto, CreateStrategyDto, UpdateStrategyDto } from "./dto/strategy.dto";

@Injectable()
export class StrategiesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateStrategyDto) {
    return this.prisma.strategy.create({
      data: { userId, name: dto.name, underlying: dto.underlying.toUpperCase(), notes: dto.notes },
    });
  }

  async list(userId: string) {
    const strategies = await this.prisma.strategy.findMany({
      where: { userId },
      include: { legs: true },
      orderBy: { createdAt: "desc" },
    });
    return strategies.map((s) => ({
      id: s.id,
      name: s.name,
      underlying: s.underlying,
      notes: s.notes,
      legCount: s.legs.length,
      createdAt: s.createdAt.toISOString(),
    }));
  }

  async findOne(userId: string, id: string) {
    const strategy = await this.getOwned(userId, id);
    const legTrades = await this.prisma.trade.findMany({
      where: { id: { in: strategy.legs.map((l) => l.tradeId) }, userId },
    });

    const pnl = computeStrategyPnl(legTrades.map((t) => this.toSharedTrade(t)));

    return {
      id: strategy.id,
      name: strategy.name,
      underlying: strategy.underlying,
      notes: strategy.notes,
      createdAt: strategy.createdAt.toISOString(),
      legs: legTrades.map((t) => ({
        tradeId: t.id,
        symbol: t.symbol,
        side: t.side,
        quantity: Number(t.quantity),
        price: Number(t.price),
        tradedAt: t.tradedAt.toISOString(),
      })),
      pnl,
    };
  }

  async update(userId: string, id: string, dto: UpdateStrategyDto) {
    await this.getOwned(userId, id);
    return this.prisma.strategy.update({ where: { id }, data: dto });
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.getOwned(userId, id);
    await this.prisma.strategy.delete({ where: { id } }); // legs cascade (ON DELETE CASCADE)
  }

  async attachLeg(userId: string, strategyId: string, dto: AttachLegDto) {
    await this.getOwned(userId, strategyId);

    const trade = await this.prisma.trade.findUnique({
      where: { id_userId: { id: dto.tradeId, userId } },
    });
    if (!trade) throw new NotFoundException("Trade not found.");

    const existingLeg = await this.prisma.strategyLeg.findUnique({ where: { tradeId: dto.tradeId } });
    if (existingLeg) {
      throw new ConflictException("This trade is already a leg of another strategy.");
    }

    return this.prisma.strategyLeg.create({
      data: { strategyId, tradeId: dto.tradeId, userId },
    });
  }

  async detachLeg(userId: string, strategyId: string, tradeId: string): Promise<void> {
    await this.getOwned(userId, strategyId);
    await this.prisma.strategyLeg.deleteMany({ where: { strategyId, tradeId, userId } });
  }

  /** Suggestions only ever consider F&O trades that aren't already a leg
   * of some strategy — see suggestStrategies' contract note for why that
   * filtering is this method's job, not the pure function's. */
  async getSuggestions(userId: string, windowMs?: number) {
    const ungroupedTrades = await this.prisma.trade.findMany({
      where: {
        userId,
        segment: { in: ["FNO_OPTIONS", "FNO_FUTURES"] },
        strategyLeg: { is: null },
      },
    });

    const suggestable: SuggestableTrade[] = ungroupedTrades.map((t) => ({
      id: t.id,
      symbol: t.symbol,
      segment: t.segment,
      tradedAt: t.tradedAt.toISOString(),
    }));

    return suggestStrategies(suggestable, windowMs);
  }

  private async getOwned(userId: string, id: string) {
    const strategy = await this.prisma.strategy.findUnique({ where: { id }, include: { legs: true } });
    if (!strategy || strategy.userId !== userId) {
      throw new NotFoundException("Strategy not found.");
    }
    return strategy;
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
