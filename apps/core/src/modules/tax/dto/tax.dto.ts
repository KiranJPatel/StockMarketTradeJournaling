import { IsIn, IsISO8601, IsNumber, IsOptional, IsPositive, IsString, Matches, Min } from "class-validator";
import { TradeSide } from "@stock-journal/shared";

const ASSESSMENT_YEAR_PATTERN = /^\d{4}-\d{2}$/;

export class GenerateTaxReportDto {
  @Matches(ASSESSMENT_YEAR_PATTERN, { message: "assessmentYear must look like 2026-27" })
  assessmentYear!: string;
}

export class CreateContractNoteEntryDto {
  @IsISO8601()
  tradeDate!: string;

  @IsString()
  symbol!: string;

  @IsIn(["BUY", "SELL"])
  side!: TradeSide;

  @IsNumber()
  @IsPositive()
  quantity!: number;

  @IsNumber()
  @IsPositive()
  price!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  fees?: number;
}

/**
 * Admin-only (see TaxController's `@Roles("ADMIN")` ruleset endpoint) —
 * replaces the "a TaxRuleset row has to be inserted by hand before
 * generateReport works for a given assessment year at all" gap the
 * README flagged. `version` isn't accepted here: TaxService auto-
 * increments it per assessmentYear (see TaxService.createRuleset), so an
 * admin correcting a mistake just posts a new ruleset for the same AY
 * rather than needing to know the current version number.
 */
export class CreateTaxRulesetDto {
  @Matches(ASSESSMENT_YEAR_PATTERN, { message: "assessmentYear must look like 2026-27" })
  assessmentYear!: string;

  @IsNumber()
  @Min(0)
  stcgRatePct!: number;

  @IsNumber()
  @Min(0)
  ltcgRatePct!: number;

  @IsNumber()
  @Min(0)
  ltcgExemptionThreshold!: number;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  equityHoldingPeriodMonths?: number;

  @IsNumber()
  @Min(0)
  taxAuditTurnoverThreshold!: number;

  @IsOptional()
  @IsString()
  notes?: string;
}
