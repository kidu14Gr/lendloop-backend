import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeService } from '../../infra/realtime/realtime.service.js';
import { EmailSender } from './channels/email-sender.js';
import { PushGateway, type PushTarget } from './channels/push-gateway.js';
import {
  channelsOf,
  type NotificationData,
  type NotificationTypeKey,
  renderNotification,
} from './notification-types.js';

/** One recipient's push + email delivery (a queue job). */
export interface DeliveryJob {
  userId: string;
  type: NotificationTypeKey;
  data: NotificationData;
  notificationId?: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Sends one notification to one user over push (browser + phone) and email,
 * rendered in that user's language. Runs in the background queue worker;
 * throwing makes BullMQ retry.
 */
@Injectable()
export class NotificationDeliveryService {
  private readonly logger = new Logger(NotificationDeliveryService.name);
  private readonly webUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushGateway,
    private readonly email: EmailSender,
    private readonly realtime: RealtimeService,
    config: ConfigService<Env, true>,
  ) {
    this.webUrl = config.get('APP_WEB_URL', { infer: true }).replace(/\/$/, '');
  }

  async deliver(job: DeliveryJob): Promise<{ push: number; email: boolean }> {
    const user = await this.prisma.user.findUnique({
      where: { id: job.userId },
      select: {
        id: true,
        email: true,
        locale: true,
        emailNotifications: true,
        status: true,
        deletedAt: true,
      },
    });
    if (!user || user.deletedAt || user.status !== 'ACTIVE')
      return { push: 0, email: false };

    const channels = channelsOf(job.type);
    const rendered = renderNotification(job.type, job.data, user.locale);
    const url = `${this.webUrl}${rendered.path}`;
    let pushed = 0;
    let emailed = false;

    // Someone reading the chat live doesn't need a push for each message.
    const skipPush =
      job.type === 'chat.message' && (await this.realtime.isOnline(user.id));

    if (channels.push && !skipPush) {
      const devices = await this.prisma.deviceToken.findMany({
        where: { userId: user.id },
      });
      if (devices.length) {
        const targets: PushTarget[] = devices.map((d) => ({
          id: d.id,
          platform: d.platform,
          token: d.token,
          webPushKeys: d.webPushKeys as PushTarget['webPushKeys'],
        }));
        const { invalidIds } = await this.push.send(targets, {
          title: rendered.title,
          body: rendered.body,
          url,
          data: {
            type: job.type,
            path: rendered.path,
            ...(job.notificationId && { notificationId: job.notificationId }),
          },
        });
        if (invalidIds.length) {
          await this.prisma.deviceToken.deleteMany({
            where: { id: { in: invalidIds } },
          });
        }
        pushed = targets.length - invalidIds.length;
      }
    }

    if (channels.email && user.email && user.emailNotifications) {
      await this.email.send({
        to: user.email,
        subject: rendered.title,
        text: `${rendered.body}\n\n${url}`,
        html:
          `<p>${escapeHtml(rendered.body)}</p>` +
          `<p><a href="${escapeHtml(url)}">${user.locale === 'am' ? 'በLendLoop ይክፈቱ' : 'Open in LendLoop'}</a></p>`,
      });
      emailed = true;
    }

    this.logger.debug('Notification delivered', {
      type: job.type,
      userId: user.id,
      pushed,
      emailed,
    });
    return { push: pushed, email: emailed };
  }
}
