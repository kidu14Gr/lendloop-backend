import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { PushGateway } from './channels/push-gateway.js';
import { DevicesService } from './devices.service.js';
import {
  listNotificationsQuerySchema,
  type RegisterDeviceInput,
  registerDeviceSchema,
  unregisterDeviceSchema,
  type UpdatePreferencesInput,
  updatePreferencesSchema,
} from './notifications.schemas.js';
import { NotificationsService } from './notifications.service.js';

@ApiTags('notifications')
@ApiBearerAuth()
@Controller()
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly devices: DevicesService,
    private readonly push: PushGateway,
  ) {}

  @Get('notifications')
  @ApiOperation({
    summary:
      'My notifications (bell list), newest first, in the request language',
  })
  list(
    @CurrentUser() user: User,
    @Query({ schema: listNotificationsQuerySchema })
    query: z.infer<typeof listNotificationsQuerySchema>,
  ) {
    return this.notifications.list(user, query);
  }

  @Get('notifications/unread-count')
  @ApiOperation({ summary: 'Unread notifications (bell badge)' })
  unread(@CurrentUser() user: User) {
    return this.notifications.unreadCount(user);
  }

  @Post('notifications/read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark all as read' })
  readAll(@CurrentUser() user: User) {
    return this.notifications.markAllRead(user);
  }

  @Post('notifications/:notificationId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark one as read' })
  read(
    @CurrentUser() user: User,
    @Param('notificationId', { schema: z.uuid() }) id: string,
  ) {
    return this.notifications.markRead(user, id);
  }

  @Get('me/notification-preferences')
  @ApiOperation({
    summary: 'My notification settings',
    description:
      'Master switches per channel (inApp, push, email) and, per category, a switch per channel. `available` says which channels a category can use at all.',
  })
  preferences(@CurrentUser() user: User) {
    return this.notifications.preferences(user);
  }

  @Patch('me/notification-preferences')
  @ApiOperation({
    summary: 'Change notification settings',
    description:
      'Send only what changes, e.g. { channels: { push: false } } or { categories: { rentals: { email: false } } }. Returns the full settings.',
  })
  updatePreferences(
    @CurrentUser() user: User,
    @Body({ schema: updatePreferencesSchema }) body: UpdatePreferencesInput,
  ) {
    return this.notifications.updatePreferences(user, body);
  }

  @Get('notifications/web-push/public-key')
  @ApiOperation({
    summary: 'VAPID public key for browser push',
    description:
      'Pass it as `applicationServerKey` to `pushManager.subscribe()`. null when browser push is not configured.',
  })
  webPushKey() {
    return { publicKey: this.push.webPushPublicKey };
  }

  @Post('me/devices')
  @ApiOperation({
    summary: 'Register this device for push',
    description:
      'Mobile: { platform: IOS|ANDROID, token: ExponentPushToken[…] }. Browser: { platform: WEB, subscription: PushSubscription.toJSON() }.',
  })
  register(
    @CurrentUser() user: User,
    @Body({ schema: registerDeviceSchema }) body: RegisterDeviceInput,
  ) {
    return this.devices.register(user, body);
  }

  @Delete('me/devices')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unregister this device (call on sign-out)' })
  unregister(
    @CurrentUser() user: User,
    @Body({ schema: unregisterDeviceSchema })
    body: z.infer<typeof unregisterDeviceSchema>,
  ): Promise<void> {
    return this.devices.unregister(user, body.token);
  }
}
