import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { cursorArgs, toPage } from '../../common/utils/pagination.js';
import type {
  Notification,
  Prisma,
  User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { QUEUES } from '../../infra/queue/queue.constants.js';
import { RealtimeService } from '../../infra/realtime/realtime.service.js';
import type { DeliveryJob } from './notification-delivery.service.js';
import {
  channelsOf,
  type NotificationData,
  type NotificationTypeKey,
  renderNotification,
} from './notification-types.js';

/** Read notifications older than this are deleted by the cleanup job. */
const RETENTION_DAYS = 90;

/** Hands delivery jobs to the background queue. Replaced by a fake in tests. */
export abstract class NotificationDispatcher {
  abstract dispatch(jobs: DeliveryJob[]): Promise<void>;
}

@Injectable()
export class QueueNotificationDispatcher extends NotificationDispatcher {
  constructor(
    @InjectQueue(QUEUES.notifications) private readonly queue: Queue,
  ) {
    super();
  }

  async dispatch(jobs: DeliveryJob[]): Promise<void> {
    if (!jobs.length) return;
    await this.queue.addBulk(jobs.map((data) => ({ name: data.type, data })));
  }
}

/**
 * Entry point for feature code: `notify(userIds, type, data)`.
 *
 * - in-app: stored in `notifications` and pushed live over the event stream;
 * - push/email: queued for background delivery (retried on failure).
 *
 * Notifying is a side effect: it never fails the action that caused it.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  async notify(
    userIds: string[],
    type: NotificationTypeKey,
    data: NotificationData,
    options: { exclude?: string } = {},
  ): Promise<void> {
    const recipients = [...new Set(userIds)].filter(
      (id) => id && id !== options.exclude,
    );
    if (!recipients.length) return;
    const channels = channelsOf(type);

    try {
      const ids = new Map<string, string>();
      if (channels.inApp) {
        const created = await this.prisma.notification.createManyAndReturn({
          data: recipients.map((userId) => ({
            userId,
            type,
            data: data as Prisma.InputJsonObject,
          })),
          select: { id: true, userId: true, createdAt: true },
        });
        for (const n of created) ids.set(n.userId, n.id);

        const users = await this.prisma.user.findMany({
          where: { id: { in: recipients } },
          select: { id: true, locale: true },
        });
        await Promise.all(
          created.map((n) => {
            const locale = users.find((u) => u.id === n.userId)?.locale ?? 'en';
            return this.realtime.publish([n.userId], {
              type: 'notification.created',
              data: {
                id: n.id,
                type,
                ...renderNotification(type, data, locale),
                createdAt: n.createdAt.toISOString(),
              },
            });
          }),
        );
      }

      if (channels.push || channels.email) {
        await this.dispatcher.dispatch(
          recipients.map((userId) => ({
            userId,
            type,
            data,
            notificationId: ids.get(userId),
          })),
        );
      }
    } catch (error) {
      this.logger.error('Failed to notify', {
        type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // ── The bell list ──────────────────────────────────────────────

  async list(
    user: User,
    query: { limit: number; cursor?: string; unreadOnly: boolean },
  ) {
    const rows = await this.prisma.notification.findMany({
      where: { userId: user.id, ...(query.unreadOnly && { readAt: null }) },
      orderBy: { id: 'desc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return { ...page, items: page.items.map((n) => this.toView(n)) };
  }

  async unreadCount(user: User): Promise<{ unread: number }> {
    return {
      unread: await this.prisma.notification.count({
        where: { userId: user.id, readAt: null },
      }),
    };
  }

  async markRead(user: User, id: string) {
    const { count } = await this.prisma.notification.updateMany({
      where: { id, userId: user.id, readAt: null },
      data: { readAt: new Date() },
    });
    if (!count) {
      const exists = await this.prisma.notification.count({
        where: { id, userId: user.id },
      });
      if (!exists) {
        throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
          message: 'Notification not found',
        });
      }
    }
    return { id, read: true };
  }

  async markAllRead(user: User) {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId: user.id, readAt: null },
      data: { readAt: new Date() },
    });
    return { marked: count };
  }

  /** Cleanup job: removes read notifications older than the retention period. */
  async cleanup(now = new Date()): Promise<number> {
    const { count } = await this.prisma.notification.deleteMany({
      where: {
        readAt: { not: null },
        createdAt: {
          lt: new Date(now.getTime() - RETENTION_DAYS * 86_400_000),
        },
      },
    });
    return count;
  }

  private toView(n: Notification) {
    const data = (n.data ?? {}) as NotificationData;
    return {
      id: n.id,
      type: n.type,
      /** Rendered in the request language. */
      ...renderNotification(n.type, data, RequestContext.locale),
      data,
      read: n.readAt !== null,
      createdAt: n.createdAt,
    };
  }
}
