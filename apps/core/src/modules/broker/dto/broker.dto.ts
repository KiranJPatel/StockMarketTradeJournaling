import { BadRequestException } from "@nestjs/common";
import { IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsPositive, IsString, Min, MinLength } from "class-validator";
import { BROKER_NAMES, BrokerName } from "@stock-journal/shared";

/**
 * One DTO covering every broker's connect payload rather than five
 * near-identical classes — every field is optional here because which
 * ones are ACTUALLY required depends on the `:broker` route param, and
 * BrokerService.buildAuthCode is what enforces that per-broker
 * requirement (with a clear error naming the missing field) rather than
 * this DTO's shape doing it. See each adapter's `exchangeAuthCode` doc
 * comment in packages/domain-logic for why the shape differs:
 * - ZERODHA / UPSTOX: `requestToken` (OAuth-redirect authorization code)
 * - ANGEL_ONE / FIVEPAISA: `clientCode` + `password` + `totp`
 * - IIFL: `secretKey`
 */
export class CompleteBrokerConnectionDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  requestToken?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  clientCode?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  password?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  totp?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  secretKey?: string;
}

export class TriggerSyncDto {
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class ListAdjustmentsQueryDto {
  @IsOptional()
  @IsIn(["PENDING", "ACCEPTED", "REJECTED", "AUTO_APPLIED"])
  status?: "PENDING" | "ACCEPTED" | "REJECTED" | "AUTO_APPLIED";
}

/**
 * Admin-only (see BrokerController's `@Roles("ADMIN")` corporate-actions
 * endpoint) — replaces the manual-DB-insert workflow the README flagged
 * as a gap. Creating a row through this endpoint also starts the
 * CorporateActionReconciliationWorkflow (see
 * BrokerService.createCorporateAction), which previously nothing did
 * even for hand-inserted rows.
 */
export class CreateCorporateActionDto {
  @IsString()
  @MinLength(1)
  symbol!: string;

  @IsIn(["SPLIT", "BONUS", "DIVIDEND"])
  actionType!: "SPLIT" | "BONUS" | "DIVIDEND";

  @IsOptional()
  @IsInt()
  @IsPositive()
  ratioFrom?: number;

  @IsOptional()
  @IsInt()
  @IsPositive()
  ratioTo?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  amountPerShare?: number;

  @IsISO8601()
  exDate!: string;
}

/** Not a class-validator DTO — `:broker` is a route param, validated by
 * this small guard function (reused by every broker-scoped endpoint)
 * instead of a pipe class. Throws a normal Nest HttpException so it
 * flows through ProblemDetailsFilter like any other validation error. */
export function assertBrokerName(value: string): BrokerName {
  if (!(BROKER_NAMES as readonly string[]).includes(value)) {
    throw new BadRequestException(`Unknown broker "${value}". Expected one of: ${BROKER_NAMES.join(", ")}.`);
  }
  return value as BrokerName;
}
