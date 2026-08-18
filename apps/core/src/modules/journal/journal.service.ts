import { Injectable, NotFoundException } from "@nestjs/common";
import { CursorPage } from "@stock-journal/shared";
import { clampLimit, decodeCursor, encodeCursor } from "../../common/pagination";
import { PrismaService } from "../../common/prisma.service";
import { Prisma } from "../../../generated/prisma-client";
import { CreateJournalEntryDto, ListJournalQueryDto, UpdateJournalEntryDto } from "./dto/journal.dto";

interface JournalCursor {
  createdAt: string;
  id: string;
}

@Injectable()
export class JournalService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateJournalEntryDto) {
    if (dto.tradeId) {
      await this.assertTradeOwned(userId, dto.tradeId);
    }
    return this.prisma.journalEntry.create({
      data: {
        userId,
        tradeId: dto.tradeId,
        title: dto.title,
        body: dto.body,
        tags: dto.tags ?? [],
      },
    });
  }

  async list(userId: string, query: ListJournalQueryDto): Promise<CursorPage<unknown>> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeCursor<JournalCursor>(query.cursor) : null;

    const where: Prisma.JournalEntryWhereInput = {
      userId,
      ...(query.tradeId ? { tradeId: query.tradeId } : {}),
      ...(cursor
        ? {
            OR: [
              { createdAt: { lt: new Date(cursor.createdAt) } },
              { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.journalEntry.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page.at(-1);

    return {
      data: page,
      pageInfo: {
        hasMore,
        nextCursor:
          hasMore && last
            ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
            : null,
      },
    };
  }

  async findOne(userId: string, id: string) {
    const entry = await this.prisma.journalEntry.findFirst({ where: { id, userId } });
    if (!entry) throw new NotFoundException("Journal entry not found.");
    return entry;
  }

  async update(userId: string, id: string, dto: UpdateJournalEntryDto) {
    await this.findOne(userId, id);
    return this.prisma.journalEntry.update({ where: { id }, data: dto });
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.findOne(userId, id);
    await this.prisma.journalEntry.delete({ where: { id } });
  }

  async addScreenshot(userId: string, id: string, fileUrl: string) {
    const entry = await this.findOne(userId, id);
    return this.prisma.journalEntry.update({
      where: { id },
      data: { screenshotUrls: [...entry.screenshotUrls, fileUrl] },
    });
  }

  private async assertTradeOwned(userId: string, tradeId: string): Promise<void> {
    const trade = await this.prisma.trade.findUnique({
      where: { id_userId: { id: tradeId, userId } },
    });
    if (!trade) throw new NotFoundException("Trade not found.");
  }
}
