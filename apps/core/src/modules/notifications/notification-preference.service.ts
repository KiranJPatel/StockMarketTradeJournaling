import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/prisma.service";
import { RegisterPushSubscriptionDto, UpdateNotificationPreferenceDto } from "./dto/notifications.dto";

@Injectable()
export class NotificationPreferenceService {
  constructor(private readonly prisma: PrismaService) {}

  async getPreference(userId: string) {
    return this.prisma.notificationPreference.upsert({
      where: { userId },
      create: { userId },
      update: {},
    });
  }

  async updatePreference(userId: string, dto: UpdateNotificationPreferenceDto) {
    return this.prisma.notificationPreference.upsert({
      where: { userId },
      create: { userId, ...dto },
      update: dto,
    });
  }

  async registerPushSubscription(userId: string, dto: RegisterPushSubscriptionDto) {
    return this.prisma.pushSubscription.upsert({
      where: { userId_endpoint: { userId, endpoint: dto.endpoint } },
      create: { userId, endpoint: dto.endpoint, p256dhKey: dto.p256dhKey, authKey: dto.authKey },
      update: { p256dhKey: dto.p256dhKey, authKey: dto.authKey },
    });
  }

  async removePushSubscription(userId: string, endpoint: string): Promise<void> {
    await this.prisma.pushSubscription.deleteMany({ where: { userId, endpoint } });
  }
}
