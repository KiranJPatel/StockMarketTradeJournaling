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
import { AuthenticatedUser, CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor";
import { AttachLegDto, CreateStrategyDto, UpdateStrategyDto } from "./dto/strategy.dto";
import { StrategiesService } from "./strategies.service";

@Controller("strategies")
@UseGuards(JwtAuthGuard)
export class StrategiesController {
  constructor(private readonly strategies: StrategiesService) {}

  @Post()
  @UseInterceptors(IdempotencyInterceptor)
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateStrategyDto) {
    return this.strategies.create(user.userId, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.strategies.list(user.userId);
  }

  @Get("suggestions")
  getSuggestions(@CurrentUser() user: AuthenticatedUser, @Query("windowMs") windowMs?: string) {
    return this.strategies.getSuggestions(user.userId, windowMs ? Number(windowMs) : undefined);
  }

  @Get(":id")
  findOne(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.strategies.findOne(user.userId, id);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() dto: UpdateStrategyDto,
  ) {
    return this.strategies.update(user.userId, id, dto);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.strategies.remove(user.userId, id);
  }

  @Post(":id/legs")
  @UseInterceptors(IdempotencyInterceptor)
  attachLeg(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Body() dto: AttachLegDto,
  ) {
    return this.strategies.attachLeg(user.userId, id, dto);
  }

  @Delete(":id/legs/:tradeId")
  @HttpCode(HttpStatus.NO_CONTENT)
  async detachLeg(
    @CurrentUser() user: AuthenticatedUser,
    @Param("id") id: string,
    @Param("tradeId") tradeId: string,
  ): Promise<void> {
    await this.strategies.detachLeg(user.userId, id, tradeId);
  }
}
