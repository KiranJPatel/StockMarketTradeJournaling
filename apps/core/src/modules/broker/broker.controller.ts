import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { BrokerName } from "@stock-journal/shared";
import { AuthenticatedUser, CurrentUser } from "../../common/decorators/current-user.decorator";
import { RateLimit } from "../../common/decorators/rate-limit.decorator";
import { Roles } from "../../common/decorators/roles.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RedisRateLimitGuard } from "../../common/guards/redis-rate-limit.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor";
import { BrokerService } from "./broker.service";
import {
  assertBrokerName,
  CompleteBrokerConnectionDto,
  CreateCorporateActionDto,
  ListAdjustmentsQueryDto,
} from "./dto/broker.dto";
import { TotpStepUpGuard } from "./totp-step-up.guard";

@Controller("broker")
@UseGuards(JwtAuthGuard)
export class BrokerController {
  constructor(private readonly broker: BrokerService) {}

  @Get(":broker/login-url")
  getLoginUrl(@Param("broker") brokerParam: string) {
    const broker: BrokerName = assertBrokerName(brokerParam);
    return { loginUrl: this.broker.getLoginUrl(broker) };
  }

  /** Step-up guarded (architecture doc §22) — a valid session alone isn't
   * enough to link a broker account holding live trading credentials.
   * Rate-limited on top of that: this endpoint accepts a password (Angel
   * One / 5paisa) or an auth code that's only valid once, so it's worth
   * protecting against brute-force guessing independent of the TOTP
   * step-up guard. */
  @Post(":broker/connect")
  @UseGuards(TotpStepUpGuard, RedisRateLimitGuard)
  @RateLimit({ name: "broker.connect", capacity: 5, refillPerSecond: 5 / 300 })
  completeConnection(
    @CurrentUser() user: AuthenticatedUser,
    @Param("broker") brokerParam: string,
    @Body() dto: CompleteBrokerConnectionDto,
  ) {
    const broker: BrokerName = assertBrokerName(brokerParam);
    return this.broker.completeConnection(user.userId, broker, dto);
  }

  @Get("connections")
  listConnections(@CurrentUser() user: AuthenticatedUser) {
    return this.broker.listConnections(user.userId);
  }

  @Delete("connections/:id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async disconnect(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.broker.disconnect(user.userId, id);
  }

  @Post("connections/:id/sync")
  @UseInterceptors(IdempotencyInterceptor)
  triggerSync(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string) {
    return this.broker.triggerSync(user.userId, id);
  }

  @Get("adjustments")
  listAdjustments(@CurrentUser() user: AuthenticatedUser, @Query() query: ListAdjustmentsQueryDto) {
    return this.broker.listAdjustments(user.userId, query.status);
  }

  @Post("adjustments/:id/accept")
  @HttpCode(HttpStatus.NO_CONTENT)
  async acceptAdjustment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.broker.decideAdjustment(user.userId, id, "ACCEPTED");
  }

  @Post("adjustments/:id/reject")
  @HttpCode(HttpStatus.NO_CONTENT)
  async rejectAdjustment(@CurrentUser() user: AuthenticatedUser, @Param("id") id: string): Promise<void> {
    await this.broker.decideAdjustment(user.userId, id, "REJECTED");
  }

  @Get("corporate-actions")
  listCorporateActions() {
    return this.broker.listCorporateActions();
  }

  /** Admin-only. See BrokerService.createCorporateAction's doc comment —
   * this is also what actually starts the reconciliation workflow, which
   * previously nothing did even for a hand-inserted row. Idempotency-key
   * protected: a retried request here (e.g. an admin's client timing out
   * and resubmitting) would otherwise create a SECOND corporate_actions
   * row and start a SECOND reconciliation workflow, proposing duplicate
   * adjustments to every affected user — a materially worse outcome than
   * the usual "duplicate row nobody notices" case most of this
   * interceptor's other uses guard against. */
  @Post("corporate-actions")
  @UseGuards(RolesGuard)
  @Roles("ADMIN")
  @UseInterceptors(IdempotencyInterceptor)
  createCorporateAction(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateCorporateActionDto) {
    return this.broker.createCorporateAction(user.userId, dto);
  }
}
