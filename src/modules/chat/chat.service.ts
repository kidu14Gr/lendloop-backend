import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  type Message,
  Prisma,
  type User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeService } from '../../infra/realtime/realtime.service.js';
import { LoansService } from '../loans/loans.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

const conversationInclude = {
  participants: {
    include: {
      user: { select: { id: true, displayName: true, avatarUrl: true } },
    },
  },
  shareResponse: {
    select: {
      id: true,
      post: { select: { id: true, title: true, type: true } },
    },
  },
  loan: {
    select: {
      id: true,
      status: true,
      listing: { select: { id: true, title: true } },
    },
  },
  messages: { orderBy: { createdAt: 'desc' }, take: 1 },
} satisfies Prisma.ConversationInclude;

type ConversationRow = Prisma.ConversationGetPayload<{
  include: typeof conversationInclude;
}>;

/** Inbox cursor: `<lastMessageAt ISO>|<id>` of the last item of the previous page. */
function parseCursor(cursor: string): { at: Date; id: string } | null {
  const [at, id] = cursor.split('|');
  const date = new Date(at ?? '');
  return id && !Number.isNaN(date.getTime()) ? { at: date, id } : null;
}

export function toMessageView(m: Message) {
  const deleted = m.deletedAt !== null;
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    /** null once the sender deleted it. */
    body: deleted ? null : m.body,
    deleted,
    createdAt: m.createdAt,
  };
}

/**
 * One-to-one conversations between neighbors, always attached to something:
 * a Neighbor Share response (created with the response) or a rental loan
 * (created the first time either party opens the chat).
 *
 * Messages go through REST; live updates are pushed with RealtimeService
 * (Server-Sent Events at GET /events).
 */
@Injectable()
export class ChatService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly loans: LoansService,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    // An app that opens its live stream has received everything sent so far.
    this.realtime.onConnect((userId) => this.markDelivered(userId));
  }

  // ── Creating conversations ─────────────────────────────────────

  /** Called by the share board inside its transaction. */
  async createForShareResponse(
    tx: Prisma.TransactionClient,
    input: {
      communityId: string;
      shareResponseId: string;
      userIds: [string, string];
      firstMessage?: { senderId: string; body: string };
    },
  ): Promise<string> {
    const now = new Date();
    const conversation = await tx.conversation.create({
      data: {
        communityId: input.communityId,
        kind: 'SHARE',
        shareResponseId: input.shareResponseId,
        lastMessageAt: now,
        participants: {
          create: input.userIds.map((userId) => ({
            userId,
            // The sender has obviously read their own first message.
            lastReadAt: userId === input.firstMessage?.senderId ? now : null,
          })),
        },
        ...(input.firstMessage && {
          messages: {
            create: {
              senderId: input.firstMessage.senderId,
              body: input.firstMessage.body,
              createdAt: now,
            },
          },
        }),
      },
    });
    return conversation.id;
  }

  /** The loan's conversation between borrower and lender (created on first use). */
  async getOrCreateForLoan(user: User, loanId: string) {
    const { loan, role } = await this.loans.access(user, loanId);
    if (role === 'moderator') throw this.notFound();

    let conversation = await this.prisma.conversation.findUnique({
      where: { loanId },
    });
    if (!conversation) {
      try {
        conversation = await this.prisma.conversation.create({
          data: {
            communityId: loan.communityId,
            kind: 'LOAN',
            loanId,
            lastMessageAt: new Date(),
            participants: {
              create: [{ userId: loan.borrowerId }, { userId: loan.lenderId }],
            },
          },
        });
        const otherId = role === 'borrower' ? loan.lenderId : loan.borrowerId;
        await this.realtime.publish([otherId], {
          type: 'conversation.created',
          data: { conversationId: conversation.id, loanId },
        });
      } catch (error) {
        // Both parties opened the chat at the same moment.
        if (!(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )) {
          throw error;
        }
        conversation = await this.prisma.conversation.findUniqueOrThrow({
          where: { loanId },
        });
      }
    }
    return this.get(user, conversation.id);
  }

  // ── Reading ────────────────────────────────────────────────────

  /** Inbox: most recent activity first, with unread counts. */
  async listMine(user: User, query: { limit: number; cursor?: string }) {
    const cursor = query.cursor ? parseCursor(query.cursor) : null;
    if (!cursor) await this.markDelivered(user.id);
    const rows = await this.prisma.conversation.findMany({
      where: {
        participants: { some: { userId: user.id } },
        ...(cursor && {
          OR: [
            { lastMessageAt: { lt: cursor.at } },
            { lastMessageAt: cursor.at, id: { lt: cursor.id } },
          ],
        }),
      },
      include: conversationInclude,
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const last = items[items.length - 1];
    return {
      items: await Promise.all(items.map((row) => this.toView(row, user.id))),
      nextCursor:
        hasMore && last?.lastMessageAt
          ? `${last.lastMessageAt.toISOString()}|${last.id}`
          : null,
    };
  }

  async get(user: User, conversationId: string) {
    const row = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        participants: { some: { userId: user.id } },
      },
      include: conversationInclude,
    });
    if (!row) throw this.notFound();
    return this.toView(row, user.id);
  }

  /** Messages, newest first. Pass `before` (a message id) for older pages. */
  async messages(
    user: User,
    conversationId: string,
    query: { limit: number; before?: string },
  ) {
    await this.assertParticipant(user.id, conversationId);
    if (!query.before) await this.markDelivered(user.id, conversationId);
    const rows = await this.prisma.message.findMany({
      where: { conversationId },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      ...(query.before && { cursor: { id: query.before }, skip: 1 }),
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    return {
      items: items.map(toMessageView),
      nextCursor: hasMore ? (items[items.length - 1]?.id ?? null) : null,
    };
  }

  /** Total unread messages, for the app badge. */
  async unreadTotal(user: User): Promise<{ unread: number }> {
    const [row] = await this.prisma.$queryRaw<{ unread: bigint }[]>`
      SELECT count(*) AS unread
      FROM "messages" m
      JOIN "conversation_participants" p
        ON p."conversation_id" = m."conversation_id" AND p."user_id" = ${user.id}::uuid
      WHERE m."sender_id" <> ${user.id}::uuid
        AND m."deleted_at" IS NULL
        AND (p."last_read_at" IS NULL OR m."created_at" > p."last_read_at")`;
    return { unread: Number(row?.unread ?? 0) };
  }

  // ── Writing ────────────────────────────────────────────────────

  async send(user: User, conversationId: string, body: string) {
    const participants = await this.assertParticipant(user.id, conversationId);
    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: { conversationId, senderId: user.id, body },
      });
      await tx.conversation.update({
        where: { id: conversationId },
        data: { lastMessageAt: created.createdAt },
      });
      await tx.conversationParticipant.update({
        where: { conversationId_userId: { conversationId, userId: user.id } },
        data: {
          lastReadAt: created.createdAt,
          lastDeliveredAt: created.createdAt,
        },
      });
      return created;
    });
    const view = toMessageView(message);
    await this.realtime.publish(participants, {
      type: 'message.created',
      data: view,
    });
    // Recipients with the app open get it right away: "delivered".
    const others = participants.filter((id) => id !== user.id);
    const online = (
      await Promise.all(
        others.map(async (id) =>
          (await this.realtime.isOnline(id)) ? id : null,
        ),
      )
    ).filter((id): id is string => id !== null);
    await Promise.all(
      online.map((id) => this.markDelivered(id, conversationId)),
    );
    // In-app now; push and email later, only if still unread.
    await this.notifications.notify(
      participants,
      'chat.message',
      {
        conversationId,
        messageId: message.id,
        actorName: user.displayName,
        messagePreview: body.length > 120 ? `${body.slice(0, 117)}…` : body,
      },
      { exclude: user.id },
    );
    return view;
  }

  /** Marks everything up to now as read and tells the other side. */
  async markRead(user: User, conversationId: string) {
    const participants = await this.assertParticipant(user.id, conversationId);
    const lastReadAt = new Date();
    await this.prisma.conversationParticipant.update({
      where: { conversationId_userId: { conversationId, userId: user.id } },
      data: { lastReadAt, lastDeliveredAt: lastReadAt },
    });
    await this.realtime.publish(participants, {
      type: 'conversation.read',
      data: {
        conversationId,
        userId: user.id,
        lastReadAt: lastReadAt.toISOString(),
      },
    });
    await this.notifications.markConversationRead(user.id, conversationId);
    return { conversationId, lastReadAt };
  }

  /** Senders can delete their own messages (the text is removed for both sides). */
  async deleteMessage(
    user: User,
    conversationId: string,
    messageId: string,
  ): Promise<void> {
    const participants = await this.assertParticipant(user.id, conversationId);
    const { count } = await this.prisma.message.updateMany({
      where: {
        id: messageId,
        conversationId,
        senderId: user.id,
        deletedAt: null,
      },
      data: { deletedAt: new Date() },
    });
    if (!count) {
      throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
        message: 'Message not found',
      });
    }
    await this.realtime.publish(participants, {
      type: 'message.deleted',
      data: { conversationId, messageId },
    });
  }

  /**
   * Records that the user's app received the messages so far (in one
   * conversation, or all of them) and tells the senders: "delivered" ticks.
   */
  async markDelivered(userId: string, conversationId?: string): Promise<void> {
    const now = new Date();
    // Conversations with messages from others newer than the last delivery.
    const pending = await this.prisma.$queryRaw<{ conversation_id: string }[]>`
      SELECT p."conversation_id"
      FROM "conversation_participants" p
      WHERE p."user_id" = ${userId}::uuid
        ${conversationId ? Prisma.sql`AND p."conversation_id" = ${conversationId}::uuid` : Prisma.empty}
        AND EXISTS (
          SELECT 1 FROM "messages" m
          WHERE m."conversation_id" = p."conversation_id"
            AND m."sender_id" <> ${userId}::uuid
            AND (p."last_delivered_at" IS NULL OR m."created_at" > p."last_delivered_at")
        )`;
    if (!pending.length) return;
    const ids = pending.map((p) => p.conversation_id);
    await this.prisma.conversationParticipant.updateMany({
      where: { userId, conversationId: { in: ids } },
      data: { lastDeliveredAt: now },
    });
    const others = await this.prisma.conversationParticipant.findMany({
      where: { conversationId: { in: ids }, userId: { not: userId } },
      select: { conversationId: true, userId: true },
    });
    await Promise.all(
      others.map((o) =>
        this.realtime.publish([o.userId], {
          type: 'conversation.delivered',
          data: {
            conversationId: o.conversationId,
            userId,
            lastDeliveredAt: now.toISOString(),
          },
        }),
      ),
    );
  }

  // ── Helpers ────────────────────────────────────────────────────

  /** Returns all participant ids, or 404 if the user isn't one of them. */
  private async assertParticipant(
    userId: string,
    conversationId: string,
  ): Promise<string[]> {
    const participants = await this.prisma.conversationParticipant.findMany({
      where: { conversationId },
      select: { userId: true },
    });
    const ids = participants.map((p) => p.userId);
    if (!ids.includes(userId)) throw this.notFound();
    return ids;
  }

  private async toView(row: ConversationRow, viewerId: string) {
    const me = row.participants.find((p) => p.userId === viewerId);
    const other = row.participants.find((p) => p.userId !== viewerId);
    const unread = await this.prisma.message.count({
      where: {
        conversationId: row.id,
        senderId: { not: viewerId },
        deletedAt: null,
        ...(me?.lastReadAt && { createdAt: { gt: me.lastReadAt } }),
      },
    });
    const last = row.messages[0];
    return {
      id: row.id,
      kind: row.kind,
      communityId: row.communityId,
      /** What the conversation is about. */
      context:
        row.kind === 'SHARE' && row.shareResponse
          ? {
              type: 'share' as const,
              shareResponseId: row.shareResponse.id,
              postId: row.shareResponse.post.id,
              postTitle: row.shareResponse.post.title,
              postType: row.shareResponse.post.type,
            }
          : row.loan
            ? {
                type: 'loan' as const,
                loanId: row.loan.id,
                loanStatus: row.loan.status,
                listingId: row.loan.listing.id,
                listingTitle: row.loan.listing.title,
              }
            : null,
      otherParticipant: other?.user ?? null,
      /** When the other person last read the conversation (for "seen" ticks). */
      otherLastReadAt: other?.lastReadAt ?? null,
      /** When the other person's app last received messages ("delivered" ticks). */
      otherLastDeliveredAt: other?.lastDeliveredAt ?? null,
      lastMessage: last ? toMessageView(last) : null,
      lastMessageAt: row.lastMessageAt,
      unreadCount: unread,
    };
  }

  private notFound(): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message: 'Conversation not found',
    });
  }
}
