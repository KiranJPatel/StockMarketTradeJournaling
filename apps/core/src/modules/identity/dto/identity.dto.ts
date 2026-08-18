import { IsEmail, IsOptional, IsString, Length, MinLength } from "class-validator";

export class SignupDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(12, { message: "password must be at least 12 characters" })
  password!: string;

  @IsString()
  @Length(1, 100)
  displayName!: string;
}

export class LoginDto {
  @IsEmail()
  email!: string;

  @IsString()
  password!: string;

  @IsOptional()
  @IsString()
  @Length(6, 6, { message: "totpCode must be a 6-digit code" })
  totpCode?: string;
}

export class VerifyTotpDto {
  @IsString()
  @Length(6, 6, { message: "totpCode must be a 6-digit code" })
  totpCode!: string;
}

export class VerifyEmailDto {
  @IsString()
  @MinLength(1)
  token!: string;
}

/**
 * DPDP Act 2023 posture (architecture doc §22: "data subject deletion
 * workflow, not just soft delete") — password re-confirmation is
 * required precisely because this is irreversible; a valid session
 * cookie alone isn't enough, same reasoning as broker-connect's TOTP
 * step-up guard for a different kind of destructive/sensitive action.
 */
export class DeleteAccountDto {
  @IsString()
  @MinLength(1)
  password!: string;
}
