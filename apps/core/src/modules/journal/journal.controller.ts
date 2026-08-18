import {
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
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { CurrentUser, AuthenticatedUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor";
import {
  CreateJournalEntryDto,
  ListJournalQueryDto,
  PresignUploadDto,
  UpdateJournalEntryDto,
} from "./dto/journal.dto";
import { JournalService } from "./journal.service";
import { StorageService } from "./storage.service";

@Controller("journal")
@UseGuards(JwtAuthGuard)
export class JournalController {
  constructor(
    private readonly journal: JournalService,
    private readonly storage: StorageService,
  ) {}

  @Post()
  @UseInterceptors(IdempotencyInterceptor)
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateJournalEntryDto) {
    return this.journal.create(user.userId, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListJournalQueryDto) {
    return this.journal.list(user.userId, query);
  }

  @Get(":id")
  findOne(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.journal.findOne(user.userId, id);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() dto: UpdateJournalEntryDto,
  ) {
    return this.journal.update(user.userId, id, dto);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.journal.remove(user.userId, id);
  }

  @Post("screenshots/presign")
  presignUpload(@CurrentUser() user: AuthenticatedUser, @Body() dto: PresignUploadDto) {
    return this.storage.presignScreenshotUpload(user.userId, dto.contentType);
  }

  /** Called by the client after it has PUT the file to `uploadUrl` from
   * the presign step above, so the entry's screenshotUrls stays in sync
   * with what's actually in the bucket. */
  @Post(":id/screenshots")
  @UseInterceptors(IdempotencyInterceptor)
  addScreenshot(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body("fileUrl") fileUrl: string,
  ) {
    return this.journal.addScreenshot(user.userId, id, fileUrl);
  }
}
