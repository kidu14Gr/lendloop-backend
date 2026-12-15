import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeService } from '../../infra/realtime/realtime.service.js';
import { RedisService } from '../../infra/redis/redis.service.js';
import { EmailSender } from './channels/email-sender.js';
import { PushGateway, type PushTarget } from './channels/push-gateway.js';
import { wants } from './notification-preferences.js';
import {
  type NotificationData,
  type NotificationTypeKey,
  renderNotification,
} from './notification-types.js';

/** One recipient's push and/or email delivery (a queue job). */
export interface DeliveryJob {
  userId: string;
  type: NotificationTypeKey;
  data: NotificationData;
  notificationId?: string;
  /** Which channels this job sends on (both when missing: older queued jobs). */
  channels?: ('push' | 'email')[];
  /** Queue delay; not part of the stored job data. */
  delayMs?: number;
}

/** At most one chat email per conversation in this window. */
const CHAT_EMAIL_COOLDOWN_S = 30 * 60;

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
    private readonly redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.webUrl = config.get('APP_WEB_URL', { infer: true }).replace(/\/$/, '');
  }

  async deliver(job: DeliveryJob): Promise<{ push: number; email: boolean }> {
    const nothing = { push: 0, email: false };
    const user = await this.prisma.user.findUnique({
      where: { id: job.userId },
      select: {
        id: true,
        email: true,
        locale: true,
        emailNotifications: true,
        notificationPrefs: true,
        status: true,
        deletedAt: true,
      },
    });
    if (!user || user.deletedAt || user.status !== 'ACTIVE') return nothing;

    const requested = job.channels ?? ['push', 'email'];
    // Preferences may have changed since the job was queued.
    let sendPush = requested.includes('push') && wants(user, job.type, 'push');
    let sendEmail =
      requested.includes('email') &&
      Boolean(user.email) &&
      wants(user, job.type, 'email');
    if (!sendPush && !sendEmail) return nothing;

    let data = job.data;
    if (job.type === 'chat.message') {
      const chat = await this.chatState(user.id, job.data);
      // Already read (chat open, or read on another device): nothing to say.
      if (!chat) return nothing;
      // Someone using the app gets the in-app notification instead.
      if (sendPush && (await this.realtime.isOnline(user.id))) sendPush = false;
      if (sendEmail) {
        // Only the latest unread message emails (a summary of all of them),
        // and at most once per conversation per cooldown.
        sendEmail =
          chat.isLatest &&
          (await this.claimChatEmail(user.id, job.data.conversationId));
      }
      data = { ...job.data, messageCount: String(chat.unread) };
      if (!sendPush && !sendEmail) return nothing;
    }

    const rendered = renderNotification(job.type, data, user.locale);
    const url = `${this.webUrl}${rendered.path}`;
    let pushed = 0;
    let emailed = false;

    if (sendPush) {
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

    if (sendEmail && user.email) {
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

  /**
   * For a chat message job: null if the recipient already read it, otherwise
   * how many messages are unread and whether this one is the newest.
   */
  private async chatState(
    userId: string,
    data: NotificationData,
  ): Promise<{ unread: number; isLatest: boolean } | null> {
    if (!data.conversationId || !data.messageId) return null;
    const [message, participant] = await Promise.all([
      this.prisma.message.findUnique({
        where: { id: data.messageId },
        select: { createdAt: true, deletedAt: true, conversationId: true },
      }),
      this.prisma.conversationParticipant.findUnique({
        where: {
          conversationId_userId: {
            conversationId: data.conversationId,
            userId,
          },
        },
        select: { lastReadAt: true },
      }),
    ]);
    if (!message || message.deletedAt || !participant) return null;
    if (participant.lastReadAt && participant.lastReadAt >= message.createdAt)
      return null;
    const unreadWhere = {
      conversationId: data.conversationId,
      senderId: { not: userId },
      deletedAt: null,
      ...(participant.lastReadAt && {
        createdAt: { gt: participant.lastReadAt },
      }),
    };
    const [unread, newer] = await Promise.all([
      this.prisma.message.count({ where: unreadWhere }),
      this.prisma.message.count({
        where: { ...unreadWhere, createdAt: { gt: message.createdAt } },
      }),
    ]);
    return { unread: Math.max(unread, 1), isLatest: newer === 0 };
  }

  /** True the first time per cooldown window for this user and conversation. */
  private async claimChatEmail(
    userId: string,
    conversationId: string | undefined,
  ): Promise<boolean> {
    if (!conversationId) return false;
    try {
      const result = await this.redis.set(
        `notify:chat-email:${userId}:${conversationId}`,
        '1',
        'EX',
        CHAT_EMAIL_COOLDOWN_S,
        'NX',
      );
      return result === 'OK';
    } catch {
      return true;
    }
  }
}
