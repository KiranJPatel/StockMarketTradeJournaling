import { IsOptional, IsString, IsUUID, MinLength } from "class-validator";

export class CreateStrategyDto {
  @IsString()
  @MinLength(1)
  name!: string;

  @IsString()
  @MinLength(1)
  underlying!: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class UpdateStrategyDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}

export class AttachLegDto {
  @IsUUID()
  tradeId!: string;
}
