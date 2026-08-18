import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";

export class UpsertCommunityProfileDto {
  @IsString()
  @MinLength(3)
  @MaxLength(30)
  @Matches(/^[a-zA-Z0-9_]+$/, { message: "handle may only contain letters, numbers, and underscores" })
  handle!: string;

  @IsOptional()
  @IsBoolean()
  optedIn?: boolean;
}

export class CreateCommunityReportDto {
  @IsString()
  @MinLength(1)
  reportedUserId!: string;

  @IsString()
  @MinLength(10, { message: "reason must be at least 10 characters — enough to actually explain the report" })
  @MaxLength(1000)
  reason!: string;
}

export class ListCommunityReportsQueryDto {
  @IsOptional()
  @IsIn(["PENDING", "DISMISSED", "ACTIONED"])
  status?: "PENDING" | "DISMISSED" | "ACTIONED";
}

export class BanReportedUserDto {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  bannedReason!: string;
}
