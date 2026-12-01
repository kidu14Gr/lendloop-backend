import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { ShareBoardService } from '../src/modules/share-board/share-board.service.js';
import { addMember, signUp, type TestAccount } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { resetDatabase } from './utils/test-database.js';

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

describe('Neighbor Share and chat (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let communityId: string;
  let dishes: string;
  let tools: string;
  let author: TestAccount;
  let neighbor: TestAccount;
  let neighbor2: TestAccount;
  let moderator: TestAccount;
  const http = () => request(app.getHttpServer());
  const posts = () => `/api/v1/communities/${communityId}/share-posts`;

  const createPost = (account: TestAccount, body: object = {}) =>
    http()
      .post(posts())
      .set('Authorization', account.auth)
      .send({ type: 'NEED', title: 'Large cooking pot for Saturday', ...body });

  const respond = (account: TestAccount, postId: string, message?: string) =>
    http()
      .post(`${posts()}/${postId}/responses`)
      .set('Authorization', account.auth)
      .send(message ? { message } : {});

  const respAction = (
    account: TestAccount,
    postId: string,
    responseId: string,
    action: string,
    body: object = {},
  ) =>
    http()
      .post(`${posts()}/${postId}/responses/${responseId}/${action}`)
      .set('Authorization', account.auth)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
    communityId = (
      await prisma.community.create({
        data: { name: 'Bole', slug: 'bole-share' },
      })
    ).id;
    dishes = (
      await prisma.category.create({
        data: {
          slug: 'dishes-s',
          scope: 'SHARE',
          translations: { en: { name: 'Dishes' }, am: { name: 'ሳህኖች' } },
        },
      })
    ).id;
    tools = (
      await prisma.category.create({
        data: {
          slug: 'tools-s',
          scope: 'RENTAL',
          translations: { en: { name: 'Tools' } },
        },
      })
    ).id;
    author = await signUp(app, prisma);
    neighbor = await signUp(app, prisma);
    neighbor2 = await signUp(app, prisma);
    moderator = await signUp(app, prisma);
    for (const a of [author, neighbor, neighbor2])
      await addMember(prisma, communityId, a.id);
    await addMember(prisma, communityId, moderator.id, 'MODERATOR');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('posts', () => {
    it('creates NEED and OFFER posts that expire by the community default', async () => {
      const res = await createPost(author, {
        categoryId: dishes,
        neededBy: at(3),
        quantity: 1,
      }).expect(201);
      expect(res.body).toMatchObject({
        type: 'NEED',
        status: 'OPEN',
        category: { id: dishes, name: 'Dishes' },
        isMine: true,
        responses: [],
        activeResponseCount: 0,
      });
      const hours =
        (new Date(res.body.expiresAt).getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(71.9);
      expect(hours).toBeLessThanOrEqual(72);

      await createPost(neighbor, {
        type: 'OFFER',
        title: 'I can lend 10 plastic chairs',
        expiresInHours: 24,
      }).expect(201);
    });

    it('validates the category tab and NEED-only fields', async () => {
      const wrongTab = await createPost(author, { categoryId: tools }).expect(
        422,
      );
      expect(wrongTab.body).toMatchObject({
        code: 'CATEGORY_NOT_USABLE',
        params: { reason: 'scope', tab: 'SHARE' },
      });
      await createPost(author, { type: 'OFFER', neededBy: at(2) }).expect(400);
      const outsider = await signUp(app, prisma);
      await createPost(outsider).expect(403);
    });

    it('lists open posts, hides expired ones, and searches in Amharic', async () => {
      await createPost(author, { title: 'ጀበና ያለው ሰው አለ?' }).expect(201);
      const old = (
        await createPost(author, { title: 'Old request' }).expect(201)
      ).body.id;
      await prisma.sharePost.update({
        where: { id: old },
        data: {
          createdAt: new Date(Date.now() - 4 * DAY),
          expiresAt: new Date(Date.now() - 1000),
        },
      });

      const list = await http()
        .get(posts())
        .set('Authorization', neighbor.auth)
        .expect(200);
      const titles = list.body.items.map((p: { title: string }) => p.title);
      expect(titles).toEqual(
        expect.arrayContaining([
          'Large cooking pot for Saturday',
          'I can lend 10 plastic chairs',
        ]),
      );
      expect(titles).not.toContain('Old request');

      const offers = await http()
        .get(`${posts()}?type=OFFER`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(
        offers.body.items.every((p: { type: string }) => p.type === 'OFFER'),
      ).toBe(true);

      const search = await http()
        .get(`${posts()}?q=${encodeURIComponent('ጀበና')}`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(search.body.items.map((p: { title: string }) => p.title)).toEqual([
        'ጀበና ያለው ሰው አለ?',
      ]);

      const mine = await http()
        .get(`${posts()}?author=me&status=EXPIRED`)
        .set('Authorization', author.auth)
        .expect(200);
      expect(mine.body.items).toEqual([
        expect.objectContaining({ id: old, status: 'EXPIRED' }),
      ]);

      expect(
        await app.get(ShareBoardService).expireDue(),
      ).toBeGreaterThanOrEqual(1);
      expect(
        (await prisma.sharePost.findUniqueOrThrow({ where: { id: old } }))
          .status,
      ).toBe('EXPIRED');
    });

    it('lets authors extend, close and delete; moderators close or remove (audited)', async () => {
      const post = (
        await createPost(author, { title: 'Need a ladder' }).expect(201)
      ).body.id;
      await http()
        .patch(`${posts()}/${post}`)
        .set('Authorization', neighbor.auth)
        .send({ title: 'Hijacked title' })
        .expect(403);
      const extended = await http()
        .patch(`${posts()}/${post}`)
        .set('Authorization', author.auth)
        .send({ extendHours: 240 })
        .expect(200);
      expect(new Date(extended.body.expiresAt).getTime()).toBeGreaterThan(
        Date.now() + 9 * DAY,
      );

      await http()
        .patch(`${posts()}/${post}`)
        .set('Authorization', moderator.auth)
        .send({ title: 'mod edit' })
        .expect(403);
      const closed = await http()
        .patch(`${posts()}/${post}`)
        .set('Authorization', moderator.auth)
        .send({ status: 'CLOSED' })
        .expect(200);
      expect(closed.body.status).toBe('CLOSED');
      await http()
        .delete(`${posts()}/${post}`)
        .set('Authorization', moderator.auth)
        .expect(204);
      const actions = (
        await prisma.auditLog.findMany({ where: { entityId: post } })
      ).map((a) => a.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'share_post.closed_by_moderator',
          'share_post.removed',
        ]),
      );
    });
  });

  describe('responses', () => {
    it('responds with a chat, then accept → lent → returned', async () => {
      const post = (
        await createPost(author, { title: 'Need a mitad for injera' }).expect(
          201,
        )
      ).body.id;
      const own = await respond(author, post).expect(409);
      expect(own.body.code).toBe('SHARE_OWN_POST');

      const response = await respond(
        neighbor,
        post,
        'I have one, come by after 5',
      ).expect(201);
      expect(response.body).toMatchObject({
        status: 'PENDING',
        message: 'I have one, come by after 5',
        responder: { id: neighbor.id },
        conversationId: expect.any(String),
      });
      const dup = await respond(neighbor, post).expect(409);
      expect(dup.body.code).toBe('SHARE_ALREADY_RESPONDED');
      await respond(neighbor2, post).expect(201);

      const asAuthor = await http()
        .get(`${posts()}/${post}`)
        .set('Authorization', author.auth)
        .expect(200);
      expect(asAuthor.body.responses).toHaveLength(2);
      const asNeighbor2 = await http()
        .get(`${posts()}/${post}`)
        .set('Authorization', neighbor2.auth)
        .expect(200);
      expect(asNeighbor2.body.responses).toHaveLength(1); // only their own
      const asOther = await http()
        .get(`${posts()}/${post}`)
        .set('Authorization', moderator.auth)
        .expect(200);
      expect(asOther.body).toMatchObject({
        responses: [],
        activeResponseCount: 2,
      });

      const id = response.body.id;
      await respAction(neighbor, post, id, 'accept').expect(409); // only the author accepts
      const accepted = await respAction(author, post, id, 'accept', {
        closePost: true,
      }).expect(200);
      expect(accepted.body.status).toBe('ACCEPTED');
      const after = await http()
        .get(`${posts()}/${post}`)
        .set('Authorization', author.auth)
        .expect(200);
      expect(after.body.status).toBe('FULFILLED');
      const late = await respond(moderator, post).expect(409);
      expect(late.body.code).toBe('SHARE_POST_CLOSED');

      await respAction(author, post, id, 'returned').expect(409); // nothing lent yet
      const lent = await respAction(neighbor, post, id, 'lent').expect(200);
      expect(lent.body.lentAt).toEqual(expect.any(String));
      await respAction(neighbor, post, id, 'withdraw').expect(409); // already lent
      const returned = await respAction(author, post, id, 'returned').expect(
        200,
      );
      expect(returned.body.returnedAt).toEqual(expect.any(String));
      await respAction(author, post, id, 'returned').expect(409);
    });

    it('re-opens the same thread when responding again after withdrawing', async () => {
      const post = (
        await createPost(author, { title: 'Need folding chairs' }).expect(201)
      ).body.id;
      const first = (await respond(neighbor, post, 'I have 4').expect(201))
        .body;
      await respAction(neighbor, post, first.id, 'withdraw').expect(200);
      const again = (
        await respond(neighbor, post, 'Actually I have 6').expect(201)
      ).body;
      expect(again).toMatchObject({
        id: first.id,
        status: 'PENDING',
        conversationId: first.conversationId,
      });

      const decline = await respAction(
        author,
        post,
        first.id,
        'decline',
      ).expect(200);
      expect(decline.body.status).toBe('DECLINED');
      await respond(neighbor, post).expect(409);
    });
  });

  describe('chat', () => {
    let conversationId: string;

    beforeAll(async () => {
      const post = (
        await createPost(author, { title: 'Need a big thermos' }).expect(201)
      ).body.id;
      conversationId = (
        await respond(neighbor2, post, 'I have one!').expect(201)
      ).body.conversationId;
    });

    it('shows the conversation in the inbox with unread counts', async () => {
      const inbox = await http()
        .get('/api/v1/conversations')
        .set('Authorization', author.auth)
        .expect(200);
      const item = inbox.body.items.find(
        (c: { id: string }) => c.id === conversationId,
      );
      expect(item).toMatchObject({
        kind: 'SHARE',
        context: {
          type: 'share',
          postTitle: 'Need a big thermos',
          postType: 'NEED',
        },
        otherParticipant: { id: neighbor2.id },
        lastMessage: { body: 'I have one!', senderId: neighbor2.id },
        unreadCount: 1,
      });
      // The newest conversation is first.
      expect(inbox.body.items[0].id).toBe(conversationId);
      const responderInbox = await http()
        .get('/api/v1/conversations')
        .set('Authorization', neighbor2.auth)
        .expect(200);
      expect(
        responderInbox.body.items.find(
          (c: { id: string }) => c.id === conversationId,
        ).unreadCount,
      ).toBe(0);
    });

    it('sends, reads, deletes, and keeps outsiders out', async () => {
      const base = `/api/v1/conversations/${conversationId}`;
      const sent = await http()
        .post(`${base}/messages`)
        .set('Authorization', author.auth)
        .send({ body: 'Great, thanks! Tomorrow 10am?' })
        .expect(201);
      await http()
        .post(`${base}/messages`)
        .set('Authorization', author.auth)
        .send({ body: '   ' })
        .expect(400);

      const unread = await http()
        .get('/api/v1/conversations/unread-count')
        .set('Authorization', neighbor2.auth)
        .expect(200);
      expect(unread.body.unread).toBeGreaterThanOrEqual(1);

      await http()
        .post(`${base}/read`)
        .set('Authorization', neighbor2.auth)
        .expect(200);
      const view = await http()
        .get(base)
        .set('Authorization', author.auth)
        .expect(200);
      expect(view.body.otherLastReadAt).toEqual(expect.any(String));
      const after = await http()
        .get('/api/v1/conversations/unread-count')
        .set('Authorization', neighbor2.auth)
        .expect(200);
      expect(after.body.unread).toBe(0);

      const messages = await http()
        .get(`${base}/messages?limit=1`)
        .set('Authorization', neighbor2.auth)
        .expect(200);
      expect(messages.body.items).toEqual([
        expect.objectContaining({ id: sent.body.id }),
      ]);
      const older = await http()
        .get(`${base}/messages?before=${messages.body.nextCursor}`)
        .set('Authorization', neighbor2.auth)
        .expect(200);
      expect(older.body.items[0].body).toBe('I have one!');

      await http()
        .delete(`${base}/messages/${sent.body.id}`)
        .set('Authorization', neighbor2.auth)
        .expect(404);
      await http()
        .delete(`${base}/messages/${sent.body.id}`)
        .set('Authorization', author.auth)
        .expect(204);
      const deleted = await http()
        .get(`${base}/messages?limit=1`)
        .set('Authorization', neighbor2.auth)
        .expect(200);
      expect(deleted.body.items[0]).toMatchObject({
        body: null,
        deleted: true,
      });

      await http().get(base).set('Authorization', moderator.auth).expect(404);
      await http()
        .post(`${base}/messages`)
        .set('Authorization', moderator.auth)
        .send({ body: 'hi' })
        .expect(404);
    });

    it('opens one chat per rental loan for borrower and owner', async () => {
      const category = (
        await prisma.category.create({
          data: {
            slug: 'tools-chat',
            scope: 'RENTAL',
            translations: { en: { name: 'Tools' } },
          },
        })
      ).id;
      const listing = (
        await http()
          .post(`/api/v1/communities/${communityId}/listings`)
          .set('Authorization', author.auth)
          .send({
            title: 'Drill',
            categoryId: category,
            pricing: { type: 'FREE' },
          })
          .expect(201)
      ).body.id;
      const loan = (
        await http()
          .post(`/api/v1/communities/${communityId}/listings/${listing}/loans`)
          .set('Authorization', neighbor.auth)
          .send({ startsAt: at(1), endsAt: at(2) })
          .expect(201)
      ).body.id;

      const [a, b] = await Promise.all([
        http()
          .post(`/api/v1/loans/${loan}/conversation`)
          .set('Authorization', neighbor.auth),
        http()
          .post(`/api/v1/loans/${loan}/conversation`)
          .set('Authorization', author.auth),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.body.id).toBe(b.body.id);
      expect(a.body.context).toMatchObject({
        type: 'loan',
        loanId: loan,
        listingTitle: 'Drill',
      });
      await http()
        .post(`/api/v1/loans/${loan}/conversation`)
        .set('Authorization', neighbor2.auth)
        .expect(404);
    });
  });

  describe('live events (SSE)', () => {
    const baseUrl = () => {
      const { port } = app.getHttpServer().address() as AddressInfo;
      return `http://127.0.0.1:${port}/api/v1`;
    };

    /** Opens the stream and resolves with the first event of `type`. */
    async function waitForEvent(
      auth: string,
      type: string,
      trigger: () => Promise<unknown>,
    ) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(`${baseUrl()}/events`, {
          headers: { Authorization: auth, Accept: 'text/event-stream' },
          signal: controller.signal,
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toContain('text/event-stream');
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let triggered = false;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) throw new Error('stream ended');
          buffer += decoder.decode(value, { stream: true });
          if (!triggered && buffer.includes('event: ready')) {
            triggered = true;
            await trigger();
          }
          const match = buffer
            .split('\n\n')
            .find((chunk) => chunk.includes(`event: ${type}\n`));
          if (match) {
            const data = match.split('\n').find((l) => l.startsWith('data: '));
            return JSON.parse(data!.slice(6)) as Record<string, unknown>;
          }
        }
      } finally {
        clearTimeout(timeout);
        controller.abort();
      }
    }

    it('pushes new messages to the other participant instantly', async () => {
      const post = (
        await createPost(author, { title: 'Need an extension cord' }).expect(
          201,
        )
      ).body.id;
      const conversation = (
        await respond(neighbor, post, 'I have one').expect(201)
      ).body.conversationId;

      const event = await waitForEvent(neighbor.auth, 'message.created', () =>
        http()
          .post(`/api/v1/conversations/${conversation}/messages`)
          .set('Authorization', author.auth)
          .send({ body: 'Live hello 👋' })
          .expect(201),
      );
      expect(event).toMatchObject({
        conversationId: conversation,
        senderId: author.id,
        body: 'Live hello 👋',
      });
    });

    it('requires authentication', async () => {
      const res = await fetch(`${baseUrl()}/events`);
      expect(res.status).toBe(401);
    });
  });
});
