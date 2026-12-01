import { Injectable } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import type { RegisterDeviceInput } from './notifications.schemas.js';

/**
 * Where to push a user's notifications: Expo tokens from the mobile app and
 * Web Push subscriptions from browsers. Registering the same device again
 * (or after another account used it) just moves it to the current user.
 */
@Injectable()
export class DevicesService {
  constructor(private readonly prisma: PrismaService) {}

  async register(user: User, input: RegisterDeviceInput) {
    const { token, webPushKeys } =
      input.platform === 'WEB'
        ? {
            token: input.subscription.endpoint,
            webPushKeys: input.subscription.keys,
          }
        : { token: input.token, webPushKeys: null };

    const device = await this.prisma.deviceToken.upsert({
      where: { token },
      create: {
        userId: user.id,
        token,
        platform: input.platform,
        webPushKeys: webPushKeys ?? undefined,
      },
      update: {
        userId: user.id,
        platform: input.platform,
        webPushKeys: webPushKeys ?? undefined,
        lastUsedAt: new Date(),
      },
    });
    return {
      id: device.id,
      platform: device.platform,
      createdAt: device.createdAt,
    };
  }

  /** On sign-out: stop pushing to this device. */
  async unregister(user: User, token: string): Promise<void> {
    await this.prisma.deviceToken.deleteMany({
      where: { userId: user.id, token },
    });
  }
}
