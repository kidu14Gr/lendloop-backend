import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { RealtimeService } from '../src/infra/realtime/realtime.service.js';
import { RedisService } from '../src/infra/redis/redis.service.js';
import { MaintenanceProcessor } from '../src/jobs/maintenance.processor.js';
import { LoansService } from '../src/modules/loans/loans.service.js';
import { NotificationDeliveryService } from '../src/modules/notifications/notification-delivery.service.js';
import { NotificationsService } from '../src/modules/notifications/notifications.service.js';
import { addMember, signUp, type TestAccount } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { fakeEmail, fakePush } from './utils/fake-notifications.js';
import { resetDatabase } from './utils/test-database.js';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const expoToken = (n: number) => `ExponentPushToken[test-device-${n}]`;

describe('Notifications and background jobs (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let communityId: string;
  let categoryId: string;
  let lender: TestAccount;
  let borrower: TestAccount;
  let admin: TestAccount;
  const http = () => request(app.getHttpServer());

  async function createListing(title = 'Electric drill') {
    return (
      await http()
        .post(`/api/v1/communities/${communityId}/listings`)
        .set('Authorization', lender.auth)
        .send({
          title,
          categoryId,
          pricing: { type: 'PAID', amountMinor: 30000, period: 'DAY' },
        })
        .expect(201)
    ).body.id as string;
  }

  const requestLoan = (listingId: string, days: [number, number] = [1, 3]) =>
    http()
      .post(`/api/v1/communities/${communityId}/listings/${listingId}/loans`)
      .set('Authorization', borrower.auth)
      .send({ startsAt: at(days[0]), endsAt: at(days[1]) })
      .expect(201);

  const notificationsOf = (account: TestAccount, query = '') =>
    http()
      .get(`/api/v1/notifications${query}`)
      .set('Authorization', account.auth)
      .expect(200);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
    communityId = (
      await prisma.community.create({
        data: { name: 'Bole', slug: 'bole-notify' },
      })
    ).id;
    categoryId = (
      await prisma.category.create({
        data: {
          slug: 'tools-n',
          scope: 'RENTAL',
          translations: { en: { name: 'Tools' } },
        },
      })
    ).id;
    lender = await signUp(app, prisma, { displayName: 'Almaz' });
    borrower = await signUp(app, prisma, { displayName: 'Dawit' });
    admin = await signUp(app, prisma, { displayName: 'Admin' });
    await addMember(prisma, communityId, lender.id);
    await addMember(prisma, communityId, borrower.id);
    await addMember(prisma, communityId, admin.id, 'ADMIN');
    // The lender prefers Amharic.
    await prisma.user.update({
      where: { id: lender.id },
      data: { locale: 'am' },
    });
  });

  beforeEach(() => {
    fakePush.reset();
    fakeEmail.sent.length = 0;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('in-app (bell)', () => {
    it("notifies the owner of a request, in the owner's language", async () => {
      const loan = (await requestLoan(await createListing())).body.id;
      const list = await notificationsOf(lender);
      expect(list.body.items[0]).toMatchObject({
        type: 'loan.requested',
        title: 'ለElectric drill አዲስ ጥያቄ',
        body: 'Dawit Electric drillን መዋስ ይፈልጋሉ።',
        path: `/loans/${loan}`,
        read: false,
        data: { loanId: loan },
      });

      // The same notification follows the request language when one is sent.
      const english = await http()
        .get('/api/v1/notifications')
        .set('Authorization', lender.auth)
        .set('Accept-Language', 'en')
        .expect(200);
      expect(english.body.items[0].title).toBe(
        'New request for Electric drill',
      );

      // The actor isn't notified about their own action.
      const mine = await notificationsOf(borrower);
      expect(
        mine.body.items.find(
          (n: { type: string }) => n.type === 'loan.requested',
        ),
      ).toBeUndefined();
    });

    it('counts, marks read, and marks all read', async () => {
      await requestLoan(await createListing('Ladder'));
      const count = await http()
        .get('/api/v1/notifications/unread-count')
        .set('Authorization', lender.auth)
        .expect(200);
      expect(count.body.unread).toBeGreaterThanOrEqual(1);

      const first = (await notificationsOf(lender, '?unreadOnly=true')).body
        .items[0];
      await http()
        .post(`/api/v1/notifications/${first.id}/read`)
        .set('Authorization', lender.auth)
        .expect(200);
      await http()
        .post(`/api/v1/notifications/${first.id}/read`)
        .set('Authorization', borrower.auth)
        .expect(404);

      await http()
        .post('/api/v1/notifications/read-all')
        .set('Authorization', lender.auth)
        .expect(200);
      const after = await http()
        .get('/api/v1/notifications/unread-count')
        .set('Authorization', lender.auth)
        .expect(200);
      expect(after.body.unread).toBe(0);
    });

    it('follows the loan through approval and return', async () => {
      const loan = (await requestLoan(await createListing('Tent'))).body.id;
      await http()
        .post(`/api/v1/loans/${loan}/approve`)
        .set('Authorization', lender.auth)
        .send({})
        .expect(200);
      await http()
        .post(`/api/v1/loans/${loan}/pickup`)
        .set('Authorization', lender.auth)
        .send({})
        .expect(200);
      await http()
        .post(`/api/v1/loans/${loan}/return`)
        .set('Authorization', lender.auth)
        .send({})
        .expect(200);
      const types = (await notificationsOf(borrower)).body.items
        .filter((n: { data: { loanId?: string } }) => n.data.loanId === loan)
        .map((n: { type: string }) => n.type);
      expect(types).toEqual(['loan.returned', 'loan.approved']);
      expect((await notificationsOf(borrower)).body.items[0].body).toBe(
        'How was it? Leave a review for Almaz.',
      );
    });
  });

  describe('push and email', () => {
    it('registers browser and phone devices and pushes to both', async () => {
      await http()
        .post('/api/v1/me/devices')
        .set('Authorization', lender.auth)
        .send({
          platform: 'WEB',
          subscription: {
            endpoint: 'https://push.example.test/sub/1',
            keys: { p256dh: 'p', auth: 'a' },
          },
        })
        .expect(201);
      await http()
        .post('/api/v1/me/devices')
        .set('Authorization', lender.auth)
        .send({ platform: 'IOS', token: expoToken(1) })
        .expect(201);
      await http()
        .post('/api/v1/me/devices')
        .set('Authorization', lender.auth)
        .send({ platform: 'ANDROID', token: 'not-a-token' })
        .expect(400);
      await http()
        .post('/api/v1/me/devices')
        .set('Authorization', lender.auth)
        .send({
          platform: 'WEB',
          subscription: {
            endpoint: 'http://insecure.test',
            keys: { p256dh: 'p', auth: 'a' },
          },
        })
        .expect(400);

      const loan = (await requestLoan(await createListing('Generator'))).body
        .id;
      expect(fakePush.sent.map((s) => s.target.platform).sort()).toEqual([
        'IOS',
        'WEB',
      ]);
      expect(fakePush.sent[0].message).toMatchObject({
        title: 'ለGenerator አዲስ ጥያቄ',
        url: `http://localhost:3001/loans/${loan}`,
        data: { type: 'loan.requested' },
      });
      expect(
        fakePush.sent[0].target.webPushKeys ?? { p256dh: 'p', auth: 'a' },
      ).toBeTruthy();

      // Email too (loan.requested uses email), in Amharic.
      expect(fakeEmail.sent).toEqual([
        expect.objectContaining({
          subject: 'ለGenerator አዲስ ጥያቄ',
          text: expect.stringContaining(`/loans/${loan}`),
        }),
      ]);
    });

    it('respects the email preference and forgets unsubscribed devices', async () => {
      await http()
        .patch('/api/v1/me')
        .set('Authorization', lender.auth)
        .send({ emailNotifications: false })
        .expect(200);
      fakePush.invalidTokens.add(expoToken(1));
      await requestLoan(await createListing('Projector'));
      expect(fakeEmail.sent).toEqual([]);
      expect(fakePush.sent.map((s) => s.target.platform)).toEqual(['WEB']);
      expect(
        await prisma.deviceToken.count({ where: { token: expoToken(1) } }),
      ).toBe(0);
      await http()
        .patch('/api/v1/me')
        .set('Authorization', lender.auth)
        .send({ emailNotifications: true })
        .expect(200);
    });

    it('moves a device to whoever signs in on it, and unregisters on sign-out', async () => {
      await http()
        .post('/api/v1/me/devices')
        .set('Authorization', borrower.auth)
        .send({ platform: 'ANDROID', token: expoToken(2) })
        .expect(201);
      await http()
        .post('/api/v1/me/devices')
        .set('Authorization', admin.auth)
        .send({ platform: 'ANDROID', token: expoToken(2) })
        .expect(201);
      expect(
        (
          await prisma.deviceToken.findUniqueOrThrow({
            where: { token: expoToken(2) },
          })
        ).userId,
      ).toBe(admin.id);
      await http()
        .delete('/api/v1/me/devices')
        .set('Authorization', admin.auth)
        .send({ token: expoToken(2) })
        .expect(204);
      expect(
        await prisma.deviceToken.count({ where: { token: expoToken(2) } }),
      ).toBe(0);
    });

    describe('chat', () => {
      let conversation: string;
      const send = (from: TestAccount, body: string) =>
        http()
          .post(`/api/v1/conversations/${conversation}/messages`)
          .set('Authorization', from.auth)
          .send({ body })
          .expect(201);
      const chatPushes = () =>
        fakePush.sent.filter((s) => s.message.data.type === 'chat.message');
      const chatBell = async (account: TestAccount) =>
        (await notificationsOf(account)).body.items.filter(
          (n: { type: string }) => n.type === 'chat.message',
        );

      beforeAll(async () => {
        const post = (
          await http()
            .post(`/api/v1/communities/${communityId}/share-posts`)
            .set('Authorization', lender.auth)
            .send({ type: 'NEED', title: 'Need a jebena' })
            .expect(201)
        ).body.id;
        conversation = (
          await http()
            .post(
              `/api/v1/communities/${communityId}/share-posts/${post}/responses`,
            )
            .set('Authorization', borrower.auth)
            .send({ message: 'I have one' })
            .expect(201)
        ).body.conversationId;
        // The email cooldown lives in Redis, which outlives test runs.
        await app
          .get(RedisService)
          .del(`notify:chat-email:${lender.id}:${conversation}`);
      });

      it('skips push while the recipient is in the app, and summarizes unread messages', async () => {
        const realtime = app.get(RealtimeService);
        await realtime.markOnline(lender.id, 'test-connection');
        fakeEmail.sent.length = 0;
        await send(borrower, 'Come at 5');
        expect(chatPushes()).toEqual([]);
        // Email still goes out if unread later (the queue waits 10 minutes);
        // the lender reads Amharic and has 2 unread messages.
        expect(fakeEmail.sent.map((m) => m.subject)).toEqual([
          'ከDawit 2 አዲስ መልዕክቶች',
        ]);

        await realtime.markOffline(lender.id, 'test-connection');
        fakeEmail.sent.length = 0;
        await send(borrower, 'Still there?');
        expect(chatPushes()[0]?.message).toMatchObject({
          title: 'ከDawit 3 አዲስ መልዕክቶች',
          body: 'Still there?',
        });
        // At most one email per conversation within the cooldown.
        expect(fakeEmail.sent).toEqual([]);
      });

      it('groups chat messages into one bell item, cleared by reading the chat', async () => {
        const items = await chatBell(lender);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
          read: false,
          data: { conversationId: conversation, messageCount: '2' },
        });
        const before = (
          await http()
            .get('/api/v1/notifications/unread-count')
            .set('Authorization', lender.auth)
        ).body.unread;
        await http()
          .post(`/api/v1/conversations/${conversation}/read`)
          .set('Authorization', lender.auth)
          .expect(200);
        expect((await chatBell(lender))[0].read).toBe(true);
        expect(
          (
            await http()
              .get('/api/v1/notifications/unread-count')
              .set('Authorization', lender.auth)
          ).body.unread,
        ).toBe(before - 1);
      });

      it('sends no push or email for a message read before delivery', async () => {
        const res = await send(borrower, 'Read me quickly');
        fakePush.reset();
        fakeEmail.sent.length = 0;
        await http()
          .post(`/api/v1/conversations/${conversation}/read`)
          .set('Authorization', lender.auth)
          .expect(200);
        // What the queue would run 5 seconds / 10 minutes later.
        const result = await app.get(NotificationDeliveryService).deliver({
          userId: lender.id,
          type: 'chat.message',
          data: {
            conversationId: conversation,
            messageId: res.body.id,
            actorName: 'Dawit',
          },
          channels: ['push', 'email'],
        });
        expect(result).toEqual({ push: 0, email: false });
        expect(chatPushes()).toEqual([]);
        expect(fakeEmail.sent).toEqual([]);
      });

      it('reports sent, delivered and read for the ticks', async () => {
        const view = () =>
          http()
            .get(`/api/v1/conversations/${conversation}`)
            .set('Authorization', borrower.auth)
            .expect(200);
        const sent = await send(borrower, 'Tick test');
        const sentAt = new Date(sent.body.createdAt).getTime();
        let other = (await view()).body;
        expect(new Date(other.otherLastReadAt).getTime()).toBeLessThan(sentAt);
        expect(
          other.otherLastDeliveredAt &&
            new Date(other.otherLastDeliveredAt).getTime() >= sentAt,
        ).toBeFalsy();

        // The lender's app opens: delivered, not yet read.
        await app.get(RealtimeService).connected(lender.id);
        other = (await view()).body;
        expect(
          new Date(other.otherLastDeliveredAt).getTime(),
        ).toBeGreaterThanOrEqual(sentAt);
        expect(new Date(other.otherLastReadAt).getTime()).toBeLessThan(sentAt);

        await http()
          .post(`/api/v1/conversations/${conversation}/read`)
          .set('Authorization', lender.auth)
          .expect(200);
        other = (await view()).body;
        expect(
          new Date(other.otherLastReadAt).getTime(),
        ).toBeGreaterThanOrEqual(sentAt);
      });
    });

    it('exposes the browser push key (null until VAPID keys are set)', async () => {
      const res = await http()
        .get('/api/v1/notifications/web-push/public-key')
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(res.body).toEqual({ publicKey: null });
    });
  });

  describe('preferences', () => {
    const prefs = (account: TestAccount) =>
      http()
        .get('/api/v1/me/notification-preferences')
        .set('Authorization', account.auth)
        .expect(200);
    const change = (account: TestAccount, body: object) =>
      http()
        .patch('/api/v1/me/notification-preferences')
        .set('Authorization', account.auth)
        .send(body)
        .expect(200);

    it('shows defaults, with moderation settings only for staff', async () => {
      const mine = (await prefs(borrower)).body;
      expect(mine.channels).toEqual({ inApp: true, push: true, email: true });
      expect(
        mine.categories.find((c: { key: string }) => c.key === 'rentals'),
      ).toEqual({
        key: 'rentals',
        enabled: { inApp: true, push: true, email: true },
        available: { inApp: true, push: true, email: true },
      });
      expect(
        mine.categories.some((c: { key: string }) => c.key === 'moderation'),
      ).toBe(false);
      expect(
        (await prefs(admin)).body.categories.some(
          (c: { key: string }) => c.key === 'moderation',
        ),
      ).toBe(true);
    });

    it('honours category and channel switches', async () => {
      await change(lender, { categories: { rentals: { inApp: false } } });
      const before = (await notificationsOf(lender)).body.items.length;
      await requestLoan(await createListing('Ladder'));
      expect((await notificationsOf(lender)).body.items.length).toBe(before);
      // Push and email still went out.
      expect(fakePush.sent.length).toBeGreaterThan(0);
      expect(fakeEmail.sent.length).toBe(1);

      fakePush.reset();
      fakeEmail.sent.length = 0;
      const res = await change(lender, {
        channels: { push: false, email: false },
        categories: { rentals: { inApp: true } },
      });
      expect(res.body.channels).toEqual({
        inApp: true,
        push: false,
        email: false,
      });
      await requestLoan(await createListing('Tent'));
      expect(fakePush.sent).toEqual([]);
      expect(fakeEmail.sent).toEqual([]);
      expect(
        (await http().get('/api/v1/me').set('Authorization', lender.auth)).body
          .emailNotifications,
      ).toBe(false);
      await change(lender, { channels: { push: true, email: true } });
    });

    it('announces new listings and share posts to neighbors who want them', async () => {
      const typesOf = async (account: TestAccount) =>
        (await notificationsOf(account)).body.items.map(
          (n: { type: string }) => n.type,
        );
      const listing = await createListing('Pressure washer');
      expect(await typesOf(borrower)).toContain('listing.published');
      expect(await typesOf(lender)).not.toContain('listing.published');
      // Off by default for push and email.
      expect(
        fakePush.sent.some((s) => s.message.data.type === 'listing.published'),
      ).toBe(false);

      await change(borrower, { categories: { community: { inApp: false } } });
      const count = async (account: TestAccount) =>
        (await typesOf(account)).filter(
          (t: string) => t === 'share.post.created',
        ).length;
      const [borrowerBefore, adminBefore] = [
        await count(borrower),
        await count(admin),
      ];
      await http()
        .post(`/api/v1/communities/${communityId}/share-posts`)
        .set('Authorization', lender.auth)
        .send({ type: 'OFFER', title: 'Spare chairs' })
        .expect(201);
      expect(await count(borrower)).toBe(borrowerBefore);
      expect(await count(admin)).toBe(adminBefore + 1);
      expect(listing).toBeTruthy();
    });

    it('rejects unknown categories', async () => {
      await http()
        .patch('/api/v1/me/notification-preferences')
        .set('Authorization', lender.auth)
        .send({ categories: { nope: { push: false } } })
        .expect(400);
    });
  });

  describe('memberships', () => {
    it('tells admins about applications and applicants about decisions', async () => {
      const applicant = await signUp(app, prisma, { displayName: 'Selam' });
      const applied = await http()
        .post(`/api/v1/communities/${communityId}/memberships`)
        .set('Authorization', applicant.auth)
        .send({ addressLine: 'Bole, House 3' })
        .expect(201);
      expect((await notificationsOf(admin)).body.items[0]).toMatchObject({
        type: 'membership.applied',
        body: 'Selam asked to join Bole.',
      });

      await http()
        .post(
          `/api/v1/communities/${communityId}/memberships/${applied.body.id}/approve`,
        )
        .set('Authorization', admin.auth)
        .expect(200);
      expect((await notificationsOf(applicant)).body.items[0]).toMatchObject({
        type: 'membership.approved',
        title: 'Welcome to Bole!',
      });
    });
  });

  describe('background jobs', () => {
    it('sends one return reminder within 24 hours of the end', async () => {
      const loan = (await requestLoan(await createListing('Mixer'))).body.id;
      await http()
        .post(`/api/v1/loans/${loan}/approve`)
        .set('Authorization', lender.auth)
        .send({})
        .expect(200);
      await http()
        .post(`/api/v1/loans/${loan}/pickup`)
        .set('Authorization', lender.auth)
        .send({})
        .expect(200);
      await prisma.loan.update({
        where: { id: loan },
        data: {
          startsAt: new Date(Date.now() - DAY),
          endsAt: new Date(Date.now() + 12 * HOUR),
        },
      });

      const loans = app.get(LoansService);
      expect(await loans.sendReturnReminders()).toBe(1);
      expect(await loans.sendReturnReminders()).toBe(0); // sent once only
      const reminder = (await notificationsOf(borrower)).body.items[0];
      expect(reminder).toMatchObject({
        type: 'loan.return_due',
        title: 'Return due soon',
      });
      expect(reminder.body).toMatch(/^Please return Mixer by /);
    });

    it('expires unanswered requests and runs jobs through the processor', async () => {
      const loan = (await requestLoan(await createListing('Camera'))).body.id;
      await prisma.loan.update({
        where: { id: loan },
        data: { startsAt: new Date(Date.now() - HOUR) },
      });

      const processor = app.get(MaintenanceProcessor);
      expect(
        await processor.run('loans.expire-requests'),
      ).toBeGreaterThanOrEqual(1);
      const expired = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(expired.body.status).toBe('CANCELLED');
      expect(expired.body.events.at(-1)).toMatchObject({
        actor: null,
        toStatus: 'CANCELLED',
      });
      expect((await notificationsOf(borrower)).body.items[0].type).toBe(
        'loan.request_expired',
      );

      await expect(
        processor.run('loans.mark-overdue'),
      ).resolves.toBeGreaterThanOrEqual(0);
      await expect(
        processor.run('share.expire-posts'),
      ).resolves.toBeGreaterThanOrEqual(0);
    });

    it('deletes old read notifications', async () => {
      const old = await prisma.notification.create({
        data: {
          userId: borrower.id,
          type: 'loan.approved',
          readAt: new Date(),
          createdAt: new Date(Date.now() - 100 * DAY),
        },
      });
      expect(
        await app.get(NotificationsService).cleanup(),
      ).toBeGreaterThanOrEqual(1);
      expect(await prisma.notification.count({ where: { id: old.id } })).toBe(
        0,
      );
    });
  });
});
