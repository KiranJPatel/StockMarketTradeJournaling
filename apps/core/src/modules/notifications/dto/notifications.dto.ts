import { IsBoolean, IsOptional, IsString } from "class-validator";

export class UpdateNotificationPreferenceDto {
  @IsOptional()
  @IsBoolean()
  emailEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  webPushEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  telegramEnabled?: boolean;

  @IsOptional()
  @IsString()
  telegramChatId?: string;
}

export class RegisterPushSubscriptionDto {
  @IsString()
  endpoint!: string;

  @IsString()
  p256dhKey!: string;

  @IsString()
  authKey!: string;
}
