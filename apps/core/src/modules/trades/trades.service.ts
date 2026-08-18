import { Injectable, NotFoundException } from "@nestjs/common";
import { CursorPage, CsvColumnMapping, CsvImportResult } from "@stock-journal/shared";
import { clampLimit, decodeCursor, encodeCursor } from "../../common/pagination";
import { PrismaService } from "../../common/prisma.service";
import { Prisma } from "../../../generated/prisma-client";
import {
  buildCsvImportPreview,
  isFuzzyDuplicate,
  mapRowToTradeInput,
  parseCsvText,
  tradeDedupeKey,
  TradeForFuzzyDedupe,
} from "./business-logic/csv-import";
import { CreateTradeDto, ListTradesQueryDto, UpdateTradeDto } from "./dto/trade.dto";

interface TradeCursor {
  tradedAt: string;
  id: string;
}

@Injectable()
export class TradesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateTradeDto) {
    return this.prisma.trade.create({
      data: {
        userId,
        symbol: dto.symbol.toUpperCase(),
        segment: dto.segment,
        side: dto.side,
        quantity: dto.quantity,
        price: dto.price,
        fees: dto.fees ?? 0,
        tradedAt: new Date(dto.tradedAt),
        source: "MANUAL",
        notes: dto.notes,
        tags: dto.tags ?? [],
      },
    });
  }

  async list(userId: string, query: ListTradesQueryDto): Promise<CursorPage<unknown>> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeCursor<TradeCursor>(query.cursor) : null;

    const where: Prisma.TradeWhereInput = {
      userId,
      ...(query.symbol ? { symbol: query.symbol.toUpperCase() } : {}),
      ...(query.segment ? { segment: query.segment } : {}),
      ...(query.side ? { side: query.side } : {}),
      ...(query.dateFrom || query.dateTo
        ? {
            tradedAt: {
              ...(query.dateFrom ? { gte: new Date(query.dateFrom) } : {}),
              ...(query.dateTo ? { lte: new Date(query.dateTo) } : {}),
            },
          }
        : {}),
      ...(cursor
        ? {
            OR: [
              { tradedAt: { lt: new Date(cursor.tradedAt) } },
              { tradedAt: new Date(cursor.tradedAt), id: { lt: cursor.id } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.trade.findMany({
      where,
      orderBy: [{ tradedAt: "desc" }, { id: "desc" }],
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
            ? encodeCursor({ tradedAt: last.tradedAt.toISOString(), id: last.id })
            : null,
      },
    };
  }

  async findOne(userId: string, id: string) {
    const trade = await this.prisma.trade.findUnique({
      where: { id_userId: { id, userId } },
      include: { journalEntries: true },
    });
    if (!trade) throw new NotFoundException("Trade not found.");
    return trade;
  }

  async update(userId: string, id: string, dto: UpdateTradeDto) {
    await this.assertOwned(userId, id);
    return this.prisma.trade.update({
      where: { id_userId: { id, userId } },
      data: {
        ...dto,
        symbol: dto.symbol ? dto.symbol.toUpperCase() : undefined,
        tradedAt: dto.tradedAt ? new Date(dto.tradedAt) : undefined,
      },
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.assertOwned(userId, id);
    await this.prisma.trade.delete({ where: { id_userId: { id, userId } } });
  }

  previewCsv(csvText: string, mapping: CsvColumnMapping) {
    const rows = parseCsvText(csvText);
    return buildCsvImportPreview(rows, mapping);
  }

  async commitCsv(
    userId: string,
    csvText: string,
    mapping: CsvColumnMapping,
  ): Promise<CsvImportResult> {
    const rows = parseCsvText(csvText);

    // Existing trades for this user in the CSV's date range, used to skip
    // exact-duplicate rows on a re-upload. Bounded by date range rather
    // than loading the user's entire trade history.
    const parsedRows = rows.map((row) => mapRowToTradeInput(row, mapping));
    const validInputs = parsedRows.flatMap((r) => (r.parsed ? [r.parsed] : []));
    const failed = parsedRows.length - validInputs.length;

    if (validInputs.length === 0) {
      return { imported: 0, skippedDuplicates: 0, failed };
    }

    const dates = validInputs.map((t) => new Date(t.tradedAt).getTime());
    const existing = await this.prisma.trade.findMany({
      where: {
        userId,
        tradedAt: { gte: new Date(Math.min(...dates)), lte: new Date(Math.max(...dates)) },
      },
      select: { symbol: true, segment: true, side: true, quantity: true, price: true, tradedAt: true },
    });
    const existingForFuzzyMatch: TradeForFuzzyDedupe[] = existing.map((t) => ({
      symbol: t.symbol,
      segment: t.segment,
      side: t.side,
      quantity: Number(t.quantity),
      price: Number(t.price),
      tradedAt: t.tradedAt.toISOString(),
    }));
    const existingKeys = new Set(existingForFuzzyMatch.map((t) => tradeDedupeKey(t)));

    const seenInBatch = new Set<string>();
    // Rows matched fuzzily within THIS batch (not against the exact-key
    // Set) accumulate here so row N can be caught as a near-duplicate of
    // row N-1 in the same file, not just against already-persisted trades.
    const seenInBatchForFuzzyMatch: TradeForFuzzyDedupe[] = [];
    const toInsert = [];
    let skippedDuplicates = 0;

    for (const input of validInputs) {
      const key = tradeDedupeKey(input);
      if (existingKeys.has(key) || seenInBatch.has(key)) {
        skippedDuplicates += 1;
        continue;
      }

      // Exact key missed — fall back to the looser same-day/price-tolerant
      // check (see isFuzzyDuplicate's doc comment) before accepting the
      // row as genuinely new. This is what actually catches the
      // "re-uploaded the same broker export with slightly different price
      // rounding" case the exact key alone doesn't.
      const isFuzzyDup =
        existingForFuzzyMatch.some((e) => isFuzzyDuplicate(input, e)) ||
        seenInBatchForFuzzyMatch.some((e) => isFuzzyDuplicate(input, e));
      if (isFuzzyDup) {
        skippedDuplicates += 1;
        continue;
      }

      seenInBatch.add(key);
      seenInBatchForFuzzyMatch.push(input);
      toInsert.push({
        userId,
        symbol: input.symbol.toUpperCase(),
        segment: input.segment,
        side: input.side,
        quantity: input.quantity,
        price: input.price,
        fees: input.fees ?? 0,
        tradedAt: new Date(input.tradedAt),
        source: "CSV_IMPORT" as const,
        tags: input.tags ?? [],
      });
    }

    if (toInsert.length > 0) {
      await this.prisma.trade.createMany({ data: toInsert });
    }

    return { imported: toInsert.length, skippedDuplicates, failed };
  }

  private async assertOwned(userId: string, id: string): Promise<void> {
    const trade = await this.prisma.trade.findUnique({ where: { id_userId: { id, userId } } });
    if (!trade) throw new NotFoundException("Trade not found.");
  }
}
