import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { CsvColumnMapping } from "@stock-journal/shared";
import { CurrentUser, AuthenticatedUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor";
import { CreateTradeDto, ListTradesQueryDto, UpdateTradeDto } from "./dto/trade.dto";
import { TradesService } from "./trades.service";

const MAX_CSV_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

@Controller("trades")
@UseGuards(JwtAuthGuard)
export class TradesController {
  constructor(private readonly trades: TradesService) {}

  @Post()
  @UseInterceptors(IdempotencyInterceptor)
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTradeDto) {
    return this.trades.create(user.userId, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListTradesQueryDto) {
    return this.trades.list(user.userId, query);
  }

  @Get(":id")
  findOne(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.trades.findOne(user.userId, id);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() dto: UpdateTradeDto,
  ) {
    return this.trades.update(user.userId, id, dto);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.trades.remove(user.userId, id);
  }

  @Post("csv/preview")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_CSV_SIZE_BYTES } }))
  previewCsv(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body("mapping") mappingJson: string | undefined,
  ) {
    const { text, mapping } = this.parseUpload(file, mappingJson);
    return this.trades.previewCsv(text, mapping);
  }

  @Post("csv/commit")
  @UseInterceptors(
    FileInterceptor("file", { limits: { fileSize: MAX_CSV_SIZE_BYTES } }),
    IdempotencyInterceptor,
  )
  commitCsv(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body("mapping") mappingJson: string | undefined,
  ) {
    const { text, mapping } = this.parseUpload(file, mappingJson);
    return this.trades.commitCsv(user.userId, text, mapping);
  }

  private parseUpload(
    file: Express.Multer.File | undefined,
    mappingJson: string | undefined,
  ): { text: string; mapping: CsvColumnMapping } {
    if (!file) {
      throw new BadRequestException("A CSV file is required (multipart field name: file).");
    }
    if (!mappingJson) {
      throw new BadRequestException(
        "A column mapping is required (multipart field name: mapping, JSON-encoded).",
      );
    }
    let mapping: CsvColumnMapping;
    try {
      mapping = JSON.parse(mappingJson) as CsvColumnMapping;
    } catch {
      throw new BadRequestException("mapping must be valid JSON.");
    }
    const required: (keyof CsvColumnMapping)[] = [
      "symbol",
      "segment",
      "side",
      "quantity",
      "price",
      "tradedAt",
    ];
    const missing = required.filter((key) => !mapping[key]);
    if (missing.length > 0) {
      throw new BadRequestException(`mapping is missing required fields: ${missing.join(", ")}`);
    }
    return { text: file.buffer.toString("utf8"), mapping };
  }
}
