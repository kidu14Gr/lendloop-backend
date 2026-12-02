import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import {
  EmailSender,
  LogEmailSender,
  ResendEmailSender,
} from './channels/email-sender.js';
import { PushGateway, WebAndExpoPushGateway } from './channels/push-gateway.js';
import { LogSmsSender, SmsSender } from './channels/sms-sender.js';
import { DevicesService } from './devices.service.js';
import { NotificationDeliveryService } from './notification-delivery.service.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsProcessor } from './notifications.processor.js';
import {
  NotificationDispatcher,
  NotificationsService,
  QueueNotificationDispatcher,
} from './notifications.service.js';

/** Global: any feature module can call NotificationsService.notify(). */
@Global()
@Module({
  controllers: [NotificationsController],
  providers: [
    NotificationsService,
    NotificationDeliveryService,
    NotificationsProcessor,
    DevicesService,
    { provide: NotificationDispatcher, useClass: QueueNotificationDispatcher },
    { provide: PushGateway, useClass: WebAndExpoPushGateway },
    // SMS_PROVIDER=log today; an Ethiopian SMS gateway is added here later.
    { provide: SmsSender, useClass: LogSmsSender },
    {
      provide: EmailSender,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        config.get('EMAIL_PROVIDER', { infer: true }) === 'resend'
          ? new ResendEmailSender(config)
          : new LogEmailSender(),
    },
  ],
  exports: [
    NotificationsService,
    NotificationDeliveryService,
    EmailSender,
    SmsSender,
  ],
})
export class NotificationsModule {}
