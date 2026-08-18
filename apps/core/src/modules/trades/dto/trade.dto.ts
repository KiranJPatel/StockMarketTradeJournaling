import { Type } from "class-transformer";
import {
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  Min,
  MinLength,
} from "class-validator";
import { TradeSegment, TradeSide } from "@stock-journal/shared";

const SEGMENTS: TradeSegment[] = [
  "EQUITY_DELIVERY",
  "EQUITY_INTRADAY",
  "FNO_FUTURES",
  "FNO_OPTIONS",
];
const SIDES: TradeSide[] = ["BUY", "SELL"];

export class CreateTradeDto {
  @IsString()
  @MinLength(1)
  symbol!: string;

  @IsIn(SEGMENTS)
  segment!: TradeSegment;

  @IsIn(SIDES)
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

  @IsDateString()
  tradedAt!: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}

export class UpdateTradeDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  symbol?: string;

  @IsOptional()
  @IsIn(SEGMENTS)
  segment?: TradeSegment;

  @IsOptional()
  @IsIn(SIDES)
  side?: TradeSide;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  quantity?: number;

  @IsOptional()
  @IsNumber()
  @IsPositive()
  price?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  fees?: number;

  @IsOptional()
  @IsDateString()
  tradedAt?: string;

  @IsOptional()
  @IsString()
  notes?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}

export class ListTradesQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsString()
  symbol?: string;

  @IsOptional()
  @IsIn(SEGMENTS)
  segment?: TradeSegment;

  @IsOptional()
  @IsIn(SIDES)
  side?: TradeSide;

  @IsOptional()
  @IsDateString()
  dateFrom?: string;

  @IsOptional()
  @IsDateString()
  dateTo?: string;
}

/** Sent as a JSON-encoded string in the `mapping` form field alongside the
 * uploaded file, since multipart/form-data can't carry a nested object
 * directly. Validated by hand in the controller after JSON.parse rather
 * than via class-validator, since it never goes through Nest's body
 * pipeline. */
export interface CsvMappingFormField {
  symbol: string;
  segment: string;
  side: string;
  quantity: string;
  price: string;
  fees?: string;
  tradedAt: string;
}
