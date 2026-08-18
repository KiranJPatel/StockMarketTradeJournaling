import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from "@nestjs/common";
import { AuthenticatedUser, CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RegisterPushSubscriptionDto, UpdateNotificationPreferenceDto } from "./dto/notifications.dto";
import { NotificationPreferenceService } from "./notification-preference.service";

@Controller("notifications")
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  constructor(private readonly preferences: NotificationPreferenceService) {}

  @Get("preferences")
  getPreference(@CurrentUser() user: AuthenticatedUser) {
    return this.preferences.getPreference(user.userId);
  }

  @Patch("preferences")
  updatePreference(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateNotificationPreferenceDto) {
    return this.preferences.updatePreference(user.userId, dto);
  }

  @Post("push-subscriptions")
  registerPushSubscription(@CurrentUser() user: AuthenticatedUser, @Body() dto: RegisterPushSubscriptionDto) {
    return this.preferences.registerPushSubscription(user.userId, dto);
  }

  @Delete("push-subscriptions/:endpoint")
  async removePushSubscription(
    @CurrentUser() user: AuthenticatedUser,
    @Param("endpoint") endpoint: string,
  ): Promise<void> {
    await this.preferences.removePushSubscription(user.userId, decodeURIComponent(endpoint));
  }
}
