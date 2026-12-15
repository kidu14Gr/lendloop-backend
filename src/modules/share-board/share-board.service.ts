import { HttpStatus, Injectable } from '@nestjs/common';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { cursorArgs, toPage } from '../../common/utils/pagination.js';
import {
  Prisma,
  type SharePost,
  type SharePostResponse,
  type ShareResponseStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeService } from '../../infra/realtime/realtime.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CategoriesService } from '../catalog/categories.service.js';
import { localize } from '../catalog/localize.js';
import { ChatService } from '../chat/chat.service.js';
import { parseCommunitySettings } from '../communities/communities.schemas.js';
import type { ListingActor } from '../listings/listing-actor.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type {
  CreateSharePostInput,
  ListSharePostsQuery,
  UpdateSharePostInput,
} from './share-board.schemas.js';

const HOUR_MS = 60 * 60 * 1000;
const FUZZY_THRESHOLD = 0.45;

/** Same shape as ListingActor: moderators may close/remove any post. */
export type ShareActor = ListingActor;

export type ResponseAction =
  'accept' | 'decline' | 'withdraw' | 'lent' | 'returned';

const person = {
  select: { id: true, displayName: true, avatarUrl: true },
} as const;

const postInclude = {
  author: person,
  category: { select: { id: true, slug: true, translations: true } },
  _count: {
    select: {
      responses: { where: { status: { in: ['PENDING', 'ACCEPTED'] } } },
    },
  },
} satisfies Prisma.SharePostInclude;

type PostRow = Prisma.SharePostGetPayload<{ include: typeof postInclude }>;

const responseInclude = {
  responder: person,
  conversation: { select: { id: true } },
} satisfies Prisma.SharePostResponseInclude;

type ResponseRow = Prisma.SharePostResponseGetPayload<{
  include: typeof responseInclude;
}>;

function isOpen(
  post: Pick<SharePost, 'status' | 'expiresAt' | 'deletedAt'>,
  now = new Date(),
) {
  return (
    post.status === 'OPEN' && post.expiresAt > now && post.deletedAt === null
  );
}

function toPostView(row: PostRow) {
  return {
    id: row.id,
    communityId: row.communityId,
    type: row.type,
    title: row.title,
    body: row.body,
    language: row.language,
    quantity: row.quantity,
    neededBy: row.neededBy,
    /** OPEN posts past `expiresAt` are reported as EXPIRED right away. */
    status:
      row.status === 'OPEN' && row.expiresAt <= new Date()
        ? 'EXPIRED'
        : row.status,
    expiresAt: row.expiresAt,
    category: row.category
      ? {
          id: row.category.id,
          name: localize(row.category.translations, row.category.slug).name,
        }
      : null,
    author: row.author,
    activeResponseCount: row._count.responses,
    createdAt: row.createdAt,
  };
}

function toResponseView(row: ResponseRow) {
  return {
    id: row.id,
    postId: row.postId,
    responder: row.responder,
    message: row.message,
    status: row.status,
    lentAt: row.lentAt,
    returnedAt: row.returnedAt,
    conversationId: row.conversation?.id ?? null,
    createdAt: row.createdAt,
  };
}

/**
 * Neighbor Share tab: free, casual sharing between neighbors ("I need a big
 * pot for Saturday", "I can lend 10 chairs"). No prices, no approval
 * workflow — a response opens a chat, and either side can tap "lent" /
 * "returned" to keep track. Posts expire automatically.
 */
@Injectable()
export class ShareBoardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly categories: CategoriesService,
    private readonly chat: ChatService,
    private readonly realtime: RealtimeService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Posts ──────────────────────────────────────────────────────

  async create(
    actor: ShareActor,
    communityId: string,
    input: CreateSharePostInput,
  ) {
    if (input.categoryId) {
      await this.categories.assertUsable(
        input.categoryId,
        communityId,
        'SHARE',
      );
    }
    const community = await this.prisma.community.findUniqueOrThrow({
      where: { id: communityId },
      select: { settings: true },
    });
    const hours =
      input.expiresInHours ??
      parseCommunitySettings(community.settings).sharePostLifetimeHours;

    const post = await this.prisma.sharePost.create({
      data: {
        communityId,
        authorId: actor.userId,
        type: input.type,
        title: input.title,
        body: input.body ?? null,
        language: input.language ?? RequestContext.locale,
        categoryId: input.categoryId ?? null,
        quantity: input.quantity ?? null,
        neededBy: input.neededBy ? new Date(input.neededBy) : null,
        expiresAt: new Date(Date.now() + hours * HOUR_MS),
      },
    });
    await this.notifications.announce(
      communityId,
      actor.userId,
      'share.post.created',
      { postId: post.id, postTitle: post.title, postType: post.type },
    );
    return this.get(actor, communityId, post.id);
  }

  async list(
    actor: ShareActor,
    communityId: string,
    query: ListSharePostsQuery,
  ) {
    const where: Prisma.SharePostWhereInput = { communityId, deletedAt: null };
    if (query.author === 'me') {
      where.authorId = actor.userId;
      if (query.status === 'EXPIRED') {
        where.OR = [
          { status: 'EXPIRED' },
          { status: 'OPEN', expiresAt: { lte: new Date() } },
        ];
      } else if (query.status === 'OPEN') {
        Object.assign(where, { status: 'OPEN', expiresAt: { gt: new Date() } });
      } else if (query.status) {
        where.status = query.status;
      }
    } else {
      Object.assign(where, { status: 'OPEN', expiresAt: { gt: new Date() } });
    }
    if (query.type) where.type = query.type;
    if (query.categoryId) {
      where.AND = [
        {
          OR: [
            { categoryId: query.categoryId },
            { category: { parentId: query.categoryId } },
          ],
        },
      ];
    }
    if (query.q) where.id = { in: await this.searchIds(communityId, query.q) };

    const rows = await this.prisma.sharePost.findMany({
      where,
      include: postInclude,
      orderBy: { id: 'desc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return { ...page, items: page.items.map(toPostView) };
  }

  /**
   * Post details. The author sees every response; a responder sees their own;
   * other neighbors see only the count.
   */
  async get(actor: ShareActor, communityId: string, postId: string) {
    const post = await this.prisma.sharePost.findFirst({
      where: { id: postId, communityId, deletedAt: null },
      include: postInclude,
    });
    if (!post) throw this.notFound();
    const isAuthor = post.authorId === actor.userId;
    const responses = await this.prisma.sharePostResponse.findMany({
      where: { postId, ...(isAuthor ? {} : { responderId: actor.userId }) },
      include: responseInclude,
      orderBy: { createdAt: 'asc' },
    });
    return {
      ...toPostView(post),
      isMine: isAuthor,
      responses: responses.map(toResponseView),
    };
  }

  async update(
    actor: ShareActor,
    communityId: string,
    postId: string,
    input: UpdateSharePostInput,
  ) {
    const post = await this.findPost(communityId, postId);
    const isAuthor = post.authorId === actor.userId;
    const moderatorClose =
      !isAuthor &&
      actor.canModerate &&
      Object.keys(input).every((k) => k === 'status') &&
      input.status === 'CLOSED';
    if (!isAuthor && !moderatorClose) throw this.forbidden();

    if (input.categoryId)
      await this.categories.assertUsable(
        input.categoryId,
        communityId,
        'SHARE',
      );
    if (input.neededBy && post.type !== 'NEED') {
      throw this.validation('neededBy', 'Only for NEED posts');
    }

    const now = new Date();
    const data: Prisma.SharePostUncheckedUpdateInput = {
      title: input.title,
      body: input.body,
      categoryId: input.categoryId,
      quantity: input.quantity,
      neededBy:
        input.neededBy === undefined
          ? undefined
          : input.neededBy && new Date(input.neededBy),
    };
    if (input.status)
      Object.assign(data, { status: input.status, closedAt: now });
    if (input.extendHours) {
      if (post.status !== 'OPEN' && post.status !== 'EXPIRED') {
        throw new AppException(
          ErrorCode.SHARE_POST_CLOSED,
          HttpStatus.CONFLICT,
        );
      }
      Object.assign(data, {
        status: 'OPEN',
        expiresAt: new Date(now.getTime() + input.extendHours * HOUR_MS),
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.sharePost.update({ where: { id: postId }, data });
      if (!isAuthor) {
        await this.audit.record(
          {
            action: 'share_post.closed_by_moderator',
            entityType: 'share_post',
            entityId: postId,
            communityId,
            metadata: { authorId: post.authorId },
          },
          tx,
        );
      }
    });
    return this.get(actor, communityId, postId);
  }

  async remove(
    actor: ShareActor,
    communityId: string,
    postId: string,
  ): Promise<void> {
    const post = await this.findPost(communityId, postId);
    const isAuthor = post.authorId === actor.userId;
    if (!isAuthor && !actor.canModerate) throw this.forbidden();
    await this.prisma.$transaction(async (tx) => {
      await tx.sharePost.update({
        where: { id: postId },
        data: { deletedAt: new Date(), status: 'CLOSED', closedAt: new Date() },
      });
      if (!isAuthor) {
        await this.audit.record(
          {
            action: 'share_post.removed',
            entityType: 'share_post',
            entityId: postId,
            communityId,
            metadata: { authorId: post.authorId, title: post.title },
          },
          tx,
        );
      }
    });
  }

  // ── Responses ──────────────────────────────────────────────────

  /** "I can help" / "I'd like that": creates the response and its chat. */
  async respond(
    actor: ShareActor,
    communityId: string,
    postId: string,
    message?: string,
  ) {
    const post = await this.findPost(communityId, postId);
    if (post.authorId === actor.userId) {
      throw new AppException(ErrorCode.SHARE_OWN_POST, HttpStatus.CONFLICT);
    }
    if (!isOpen(post))
      throw new AppException(ErrorCode.SHARE_POST_CLOSED, HttpStatus.CONFLICT);

    const result = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.sharePostResponse.findUnique({
        where: { postId_responderId: { postId, responderId: actor.userId } },
        include: { conversation: { select: { id: true } } },
      });
      if (existing && existing.status !== 'WITHDRAWN') {
        throw new AppException(
          ErrorCode.SHARE_ALREADY_RESPONDED,
          HttpStatus.CONFLICT,
          {
            params: { status: existing.status },
          },
        );
      }

      if (existing) {
        // Responding again after withdrawing: reopen the same thread.
        const reopened = await tx.sharePostResponse.update({
          where: { id: existing.id },
          data: { status: 'PENDING', message: message ?? existing.message },
        });
        return {
          response: reopened,
          conversationId: existing.conversation?.id ?? null,
          created: false,
        };
      }

      const response = await tx.sharePostResponse.create({
        data: { postId, responderId: actor.userId, message: message ?? null },
      });
      const conversationId = await this.chat.createForShareResponse(tx, {
        communityId,
        shareResponseId: response.id,
        userIds: [post.authorId, actor.userId],
        ...(message && {
          firstMessage: { senderId: actor.userId, body: message },
        }),
      });
      return { response, conversationId, created: true };
    });

    if (result.created && result.conversationId) {
      await this.realtime.publish([post.authorId], {
        type: 'conversation.created',
        data: {
          conversationId: result.conversationId,
          postId,
          shareResponseId: result.response.id,
        },
      });
    }
    if (result.created || result.response.status === 'PENDING') {
      const responder = await this.prisma.user.findUnique({
        where: { id: actor.userId },
        select: { displayName: true },
      });
      await this.notifications.notify(
        [post.authorId],
        'share.response.created',
        {
          postId,
          communityId,
          postTitle: post.title,
          actorName: responder?.displayName,
          conversationId: result.conversationId ?? undefined,
        },
      );
    }
    return this.responseView(result.response.id);
  }

  async actOnResponse(
    actor: ShareActor,
    communityId: string,
    postId: string,
    responseId: string,
    action: ResponseAction,
    options: { closePost?: boolean } = {},
  ) {
    const post = await this.findPost(communityId, postId);
    const response = await this.prisma.sharePostResponse.findFirst({
      where: { id: responseId, postId },
    });
    if (!response) throw this.notFound('Response not found');

    const isAuthor = post.authorId === actor.userId;
    const isResponder = response.responderId === actor.userId;
    if (!isAuthor && !isResponder) throw this.notFound('Response not found');

    const now = new Date();
    const { from, data } = this.transition(action, response, {
      isAuthor,
      isResponder,
      now,
    });

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.sharePostResponse.updateMany({
        where: {
          id: responseId,
          status: { in: from },
          lentAt: response.lentAt,
          returnedAt: response.returnedAt,
        },
        data,
      });
      if (!count) throw this.invalidTransition(action, response.status);
      if (action === 'accept' && options.closePost && post.status === 'OPEN') {
        await tx.sharePost.update({
          where: { id: postId },
          data: { status: 'FULFILLED', closedAt: now },
        });
      }
    });

    const otherId = isAuthor ? response.responderId : post.authorId;
    await this.realtime.publish([otherId], {
      type: 'share.response.updated',
      data: { postId, shareResponseId: responseId, action },
    });
    if (action === 'accept') {
      const author = await this.prisma.user.findUnique({
        where: { id: actor.userId },
        select: { displayName: true },
      });
      await this.notifications.notify(
        [response.responderId],
        'share.response.accepted',
        {
          postId,
          communityId,
          postTitle: post.title,
          actorName: author?.displayName,
        },
      );
    }
    return this.responseView(responseId);
  }

  /**
   * Background job (Phase 9): OPEN posts past `expiresAt` become EXPIRED.
   * (Reads already treat them as expired; this keeps the table tidy.)
   */
  async expireDue(now = new Date()): Promise<number> {
    const due = await this.prisma.sharePost.findMany({
      where: { status: 'OPEN', expiresAt: { lte: now } },
      select: { id: true, authorId: true, communityId: true, title: true },
      take: 1000,
    });
    let expired = 0;
    for (const post of due) {
      const { count } = await this.prisma.sharePost.updateMany({
        where: { id: post.id, status: 'OPEN' },
        data: { status: 'EXPIRED' },
      });
      if (!count) continue;
      expired++;
      await this.notifications.notify([post.authorId], 'share.post.expired', {
        postId: post.id,
        communityId: post.communityId,
        postTitle: post.title,
      });
    }
    return expired;
  }

  // ── Helpers ────────────────────────────────────────────────────

  /**
   * Response rules:
   *   PENDING ──accept (author)──► ACCEPTED ──lent (either)──► …lentAt ──returned (either)──► …returnedAt
   *      │ decline (author) / withdraw (responder), allowed until something was lent
   */
  private transition(
    action: ResponseAction,
    response: SharePostResponse,
    who: { isAuthor: boolean; isResponder: boolean; now: Date },
  ): {
    from: ShareResponseStatus[];
    data: Prisma.SharePostResponseUpdateManyMutationInput;
  } {
    const fail = () => this.invalidTransition(action, response.status);
    switch (action) {
      case 'accept':
        if (!who.isAuthor) throw fail();
        return { from: ['PENDING'], data: { status: 'ACCEPTED' } };
      case 'decline':
        if (!who.isAuthor || response.lentAt) throw fail();
        return { from: ['PENDING', 'ACCEPTED'], data: { status: 'DECLINED' } };
      case 'withdraw':
        if (!who.isResponder || response.lentAt) throw fail();
        return { from: ['PENDING', 'ACCEPTED'], data: { status: 'WITHDRAWN' } };
      case 'lent':
        if (response.lentAt) throw fail();
        return { from: ['ACCEPTED'], data: { lentAt: who.now } };
      case 'returned':
        if (!response.lentAt || response.returnedAt) throw fail();
        return { from: ['ACCEPTED'], data: { returnedAt: who.now } };
    }
  }

  private async responseView(id: string) {
    const row = await this.prisma.sharePostResponse.findUniqueOrThrow({
      where: { id },
      include: responseInclude,
    });
    return toResponseView(row);
  }

  private async findPost(
    communityId: string,
    postId: string,
  ): Promise<SharePost> {
    const post = await this.prisma.sharePost.findFirst({
      where: { id: postId, communityId, deletedAt: null },
    });
    if (!post) throw this.notFound();
    return post;
  }

  private async searchIds(communityId: string, q: string): Promise<string[]> {
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "share_posts"
      WHERE "community_id" = ${communityId}::uuid
        AND "deleted_at" IS NULL
        AND ("title" ILIKE ${pattern}
          OR "body" ILIKE ${pattern}
          OR word_similarity(${q}, "title") > ${FUZZY_THRESHOLD})
      LIMIT 500`;
    return rows.map((r) => r.id);
  }

  private invalidTransition(action: string, status: string): AppException {
    return new AppException(
      ErrorCode.SHARE_RESPONSE_INVALID_TRANSITION,
      HttpStatus.CONFLICT,
      {
        params: { action, status },
      },
    );
  }

  private validation(field: string, message: string): AppException {
    return new AppException(
      ErrorCode.VALIDATION_FAILED,
      HttpStatus.BAD_REQUEST,
      {
        message: 'Request validation failed',
        details: [{ field, message }],
      },
    );
  }

  private forbidden(): AppException {
    return new AppException(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN, {
      message: 'Only the author can change this post',
    });
  }

  private notFound(message = 'Post not found'): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message,
    });
  }
}
