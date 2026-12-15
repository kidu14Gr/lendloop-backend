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
  type Channel,
  mergePreferences,
  preferencesView,
  wants,
} from './notification-preferences.js';
import type { UpdatePreferencesInput } from './notifications.schemas.js';
import {
  type NotificationData,
  type NotificationTypeKey,
  renderNotification,
} from './notification-types.js';

/**
 * Chat push waits a moment so a message read right away (chat open) doesn't
 * buzz the phone; chat email waits longer and is skipped if read by then.
 */
export const CHAT_PUSH_DELAY_MS = 5_000;
export const CHAT_EMAIL_DELAY_MS = 10 * 60_000;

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
    await this.queue.addBulk(
      jobs.map(({ delayMs, ...data }) => ({
        name: data.type,
        data,
        ...(delayMs && { opts: { delay: delayMs } }),
      })),
    );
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
    const ids = [...new Set(userIds)].filter(
      (id) => id && id !== options.exclude,
    );
    if (!ids.length) return;

    try {
      const users = await this.prisma.user.findMany({
        where: { id: { in: ids }, deletedAt: null, status: 'ACTIVE' },
        select: {
          id: true,
          locale: true,
          emailNotifications: true,
          notificationPrefs: true,
        },
      });
      const wanting = (channel: Channel) =>
        users.filter((u) => wants(u, type, channel));

      const inApp = wanting('inApp');
      const notificationIds = new Map<string, string>();
      if (inApp.length) {
        const rows = await this.createInApp(
          inApp.map((u) => u.id),
          type,
          data,
        );
        await Promise.all(
          rows.map((n) => {
            notificationIds.set(n.userId, n.id);
            const locale = inApp.find((u) => u.id === n.userId)?.locale ?? 'en';
            return this.realtime.publish([n.userId], {
              type: 'notification.created',
              data: {
                id: n.id,
                type,
                ...renderNotification(type, n.data, locale),
                data: n.data,
                createdAt: n.createdAt.toISOString(),
              },
            });
          }),
        );
      }

      // Final checks (preferences, chat read) happen again at delivery time.
      const push = new Set(wanting('push').map((u) => u.id));
      const email = new Set(wanting('email').map((u) => u.id));
      const jobs: DeliveryJob[] = [];
      for (const { id: userId } of users) {
        const base = {
          userId,
          type,
          data,
          notificationId: notificationIds.get(userId),
        };
        if (type === 'chat.message') {
          if (push.has(userId))
            jobs.push({
              ...base,
              channels: ['push'],
              delayMs: CHAT_PUSH_DELAY_MS,
            });
          if (email.has(userId))
            jobs.push({
              ...base,
              channels: ['email'],
              delayMs: CHAT_EMAIL_DELAY_MS,
            });
        } else {
          const channels = [
            ...(push.has(userId) ? (['push'] as const) : []),
            ...(email.has(userId) ? (['email'] as const) : []),
          ];
          if (channels.length) jobs.push({ ...base, channels });
        }
      }
      await this.dispatcher.dispatch(jobs);
    } catch (error) {
      this.logger.error('Failed to notify', {
        type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Tells the whole community about something new (a listing went live, a
   * share post was created), except the author. Members choose in their
   * settings whether they want these ("New in your community").
   */
  async announce(
    communityId: string,
    authorId: string,
    type: 'listing.published' | 'share.post.created',
    data: NotificationData,
  ): Promise<void> {
    try {
      const [author, members] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: authorId },
          select: { displayName: true },
        }),
        this.prisma.membership.findMany({
          where: { communityId, status: 'ACTIVE', userId: { not: authorId } },
          select: { userId: true },
        }),
      ]);
      await this.notify(
        members.map((m) => m.userId),
        type,
        { ...data, communityId, actorName: author?.displayName ?? '' },
      );
    } catch (error) {
      this.logger.error('Failed to announce', {
        type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Stores bell items. Chat messages are grouped: a new message replaces the
   * conversation's unread item and bumps its count, so the bell counts
   * conversations, not every single message.
   */
  private async createInApp(
    userIds: string[],
    type: NotificationTypeKey,
    data: NotificationData,
  ) {
    const select = { id: true, userId: true, createdAt: true, data: true };
    const toRow = (n: {
      id: string;
      userId: string;
      createdAt: Date;
      data: unknown;
    }) => ({
      ...n,
      data: (n.data ?? {}) as NotificationData,
    });

    if (type !== 'chat.message' || !data.conversationId) {
      const created = await this.prisma.notification.createManyAndReturn({
        data: userIds.map((userId) => ({
          userId,
          type,
          data: data as Prisma.InputJsonObject,
        })),
        select,
      });
      return created.map(toRow);
    }

    const conversationId = data.conversationId;
    return this.prisma.$transaction(async (tx) => {
      const previous = await tx.notification.findMany({
        where: {
          userId: { in: userIds },
          type,
          readAt: null,
          data: { path: ['conversationId'], equals: conversationId },
        },
        select: { id: true, userId: true, data: true },
      });
      if (previous.length) {
        await tx.notification.deleteMany({
          where: { id: { in: previous.map((p) => p.id) } },
        });
      }
      const countFor = (userId: string) =>
        previous
          .filter((p) => p.userId === userId)
          .reduce(
            (sum, p) =>
              sum +
              Number((p.data as NotificationData | null)?.messageCount ?? 1),
            0,
          ) + 1;
      const created = await tx.notification.createManyAndReturn({
        data: userIds.map((userId) => ({
          userId,
          type,
          data: {
            ...data,
            messageCount: String(countFor(userId)),
          } as Prisma.InputJsonObject,
        })),
        select,
      });
      return created.map(toRow);
    });
  }

  /** Reading a conversation clears its chat bell item. */
  async markConversationRead(
    userId: string,
    conversationId: string,
  ): Promise<void> {
    const { count } = await this.prisma.notification.updateMany({
      where: {
        userId,
        type: 'chat.message',
        readAt: null,
        data: { path: ['conversationId'], equals: conversationId },
      },
      data: { readAt: new Date() },
    });
    if (count) await this.publishUnread(userId);
  }

  /** Tells all of the user's open apps the new bell count. */
  private async publishUnread(userId: string): Promise<void> {
    const unread = await this.prisma.notification.count({
      where: { userId, readAt: null },
    });
    await this.realtime.publish([userId], {
      type: 'notifications.read',
      data: { unread },
    });
  }

  // ── Preferences ────────────────────────────────────────────────

  async preferences(user: User) {
    return preferencesView(user, await this.isStaff(user));
  }

  async updatePreferences(user: User, input: UpdatePreferencesInput) {
    const { email, ...masters } = input.channels ?? {};
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        notificationPrefs: mergePreferences(user.notificationPrefs, {
          channels: masters,
          categories: input.categories,
        }) as Prisma.InputJsonObject,
        ...(email !== undefined && { emailNotifications: email }),
      },
    });
    return preferencesView(updated, await this.isStaff(user));
  }

  /** Moderators and admins also get moderation notifications. */
  private async isStaff(user: User): Promise<boolean> {
    if (user.platformRole === 'SUPER_ADMIN') return true;
    const count = await this.prisma.membership.count({
      where: {
        userId: user.id,
        status: 'ACTIVE',
        role: { in: ['MODERATOR', 'ADMIN'] },
      },
    });
    return count > 0;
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
    if (count) await this.publishUnread(user.id);
    else {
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
    if (count) await this.publishUnread(user.id);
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
