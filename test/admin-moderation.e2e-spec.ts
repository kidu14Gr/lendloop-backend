import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { addMember, signUp, type TestAccount } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { resetDatabase } from './utils/test-database.js';

describe('Moderation and admin (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let communityId: string;
  let otherCommunityId: string;
  let superAdmin: TestAccount;
  let admin: TestAccount;
  let moderator: TestAccount;
  let reporter: TestAccount;
  let reporter2: TestAccount;
  let offender: TestAccount;
  let listingId: string;
  let postId: string;
  let messageId: string;
  const http = () => request(app.getHttpServer());
  const reports = () => `/api/v1/communities/${communityId}/reports`;

  const report = (account: TestAccount, body: object) =>
    http()
      .post(reports())
      .set('Authorization', account.auth)
      .send({ reason: 'SPAM', ...body });

  const bell = async (account: TestAccount) =>
    (
      await http()
        .get('/api/v1/notifications')
        .set('Authorization', account.auth)
        .expect(200)
    ).body.items.map((n: { type: string }) => n.type);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
    communityId = (
      await prisma.community.create({
        data: { name: 'Bole', slug: 'bole-admin' },
      })
    ).id;
    otherCommunityId = (
      await prisma.community.create({
        data: { name: 'Kazanchis', slug: 'kaz-admin' },
      })
    ).id;
    superAdmin = await signUp(app, prisma, {
      platformRole: 'SUPER_ADMIN',
      displayName: 'Root',
    });
    admin = await signUp(app, prisma, { displayName: 'Admin' });
    moderator = await signUp(app, prisma, { displayName: 'Mod' });
    reporter = await signUp(app, prisma, { displayName: 'Reporter' });
    reporter2 = await signUp(app, prisma, { displayName: 'Reporter2' });
    offender = await signUp(app, prisma, { displayName: 'Offender' });
    await addMember(prisma, communityId, admin.id, 'ADMIN');
    await addMember(prisma, communityId, moderator.id, 'MODERATOR');
    for (const a of [reporter, reporter2, offender])
      await addMember(prisma, communityId, a.id);

    const category = await prisma.category.create({
      data: {
        slug: 'tools-admin',
        scope: 'BOTH',
        translations: { en: { name: 'Tools' }, am: { name: 'መሳሪያዎች' } },
      },
    });
    listingId = (
      await http()
        .post(`/api/v1/communities/${communityId}/listings`)
        .set('Authorization', offender.auth)
        .send({
          title: 'Totally real iPhone',
          categoryId: category.id,
          pricing: { type: 'FREE' },
        })
        .expect(201)
    ).body.id;
    postId = (
      await http()
        .post(`/api/v1/communities/${communityId}/share-posts`)
        .set('Authorization', offender.auth)
        .send({ type: 'OFFER', title: 'Free stuff, DM me' })
        .expect(201)
    ).body.id;
    const conversation = (
      await http()
        .post(
          `/api/v1/communities/${communityId}/share-posts/${postId}/responses`,
        )
        .set('Authorization', reporter.auth)
        .send({ message: 'Hi' })
        .expect(201)
    ).body.conversationId;
    messageId = (
      await http()
        .post(`/api/v1/conversations/${conversation}/messages`)
        .set('Authorization', offender.auth)
        .send({ body: 'Send me money first' })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('reporting', () => {
    it('files a report with a content snapshot and notifies moderators', async () => {
      const res = await report(reporter, {
        targetType: 'LISTING',
        targetId: listingId,
        reason: 'FRAUD',
        description: 'Scam',
      }).expect(201);
      expect(res.body).toMatchObject({ status: 'OPEN' });
      expect(await bell(moderator)).toContain('report.created');
      expect(await bell(admin)).toContain('report.created');

      const stored = await prisma.report.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(stored.snapshot).toMatchObject({
        title: 'Totally real iPhone',
        authorId: offender.id,
      });
    });

    it('refuses duplicates, self-reports, unknown and foreign targets', async () => {
      expect(
        (
          await report(reporter, {
            targetType: 'LISTING',
            targetId: listingId,
          }).expect(409)
        ).body.code,
      ).toBe('REPORT_DUPLICATE');
      expect(
        (
          await report(offender, {
            targetType: 'LISTING',
            targetId: listingId,
          }).expect(409)
        ).body.code,
      ).toBe('CANNOT_REPORT_SELF');
      expect(
        (
          await report(reporter, {
            targetType: 'USER',
            targetId: reporter.id,
          }).expect(409)
        ).body.code,
      ).toBe('CANNOT_REPORT_SELF');
      const missing = await report(reporter, {
        targetType: 'LISTING',
        targetId: '0198c0de-0000-7000-8000-000000000000',
      }).expect(404);
      expect(missing.body.code).toBe('REPORT_TARGET_NOT_FOUND');

      const stranger = await signUp(app, prisma);
      await addMember(prisma, otherCommunityId, stranger.id);
      await report(reporter, {
        targetType: 'USER',
        targetId: stranger.id,
      }).expect(404);
      await report(stranger, {
        targetType: 'LISTING',
        targetId: listingId,
      }).expect(403); // not a member here
    });

    it('lets only chat participants report a message', async () => {
      await report(moderator, {
        targetType: 'MESSAGE',
        targetId: messageId,
      }).expect(404);
      const res = await report(reporter, {
        targetType: 'MESSAGE',
        targetId: messageId,
        reason: 'FRAUD',
      }).expect(201);
      const stored = await prisma.report.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(stored.snapshot).toMatchObject({
        body: 'Send me money first',
        authorId: offender.id,
      });
    });
  });

  describe('moderation queue', () => {
    it('is only for moderators and groups reports on the same item', async () => {
      await report(reporter2, {
        targetType: 'LISTING',
        targetId: listingId,
      }).expect(201);
      await http()
        .get(reports())
        .set('Authorization', reporter.auth)
        .expect(403);

      const queue = await http()
        .get(reports())
        .set('Authorization', moderator.auth)
        .expect(200);
      const listingReports = queue.body.items.filter(
        (r: { targetId: string }) => r.targetId === listingId,
      );
      expect(listingReports).toHaveLength(2);
      expect(listingReports[0]).toMatchObject({
        status: 'OPEN',
        openReportsOnTarget: 2,
        reporter: { id: reporter.id },
        snapshot: { title: 'Totally real iPhone' },
      });
    });

    it("doesn't let a moderator handle a report about themselves", async () => {
      const id = (
        await report(reporter, {
          targetType: 'USER',
          targetId: moderator.id,
          reason: 'INAPPROPRIATE',
        }).expect(201)
      ).body.id;
      for (const action of ['review', 'dismiss']) {
        const res = await http()
          .post(`${reports()}/${id}/${action}`)
          .set('Authorization', moderator.auth)
          .send({})
          .expect(403);
        expect(res.body.code).toBe('REPORT_ABOUT_YOU');
      }
      await http()
        .post(`${reports()}/${id}/dismiss`)
        .set('Authorization', admin.auth)
        .send({})
        .expect(200);
    });

    it('resolves with content removal, closing every report on the item', async () => {
      const queue = await http()
        .get(`${reports()}?targetType=LISTING`)
        .set('Authorization', moderator.auth)
        .expect(200);
      const first = queue.body.items[0].id;

      await http()
        .post(`${reports()}/${first}/review`)
        .set('Authorization', moderator.auth)
        .expect(200);
      const again = await http()
        .post(`${reports()}/${first}/review`)
        .set('Authorization', moderator.auth)
        .expect(409);
      expect(again.body).toMatchObject({
        code: 'REPORT_INVALID_TRANSITION',
        params: { action: 'review', status: 'REVIEWING' },
      });

      const resolved = await http()
        .post(`${reports()}/${first}/resolve`)
        .set('Authorization', moderator.auth)
        .send({ resolution: 'Fraudulent listing removed', removeContent: true })
        .expect(200);
      expect(resolved.body).toMatchObject({
        status: 'RESOLVED',
        resolvedBy: { id: moderator.id },
      });

      await http()
        .get(`/api/v1/communities/${communityId}/listings/${listingId}`)
        .set('Authorization', reporter.auth)
        .expect(404);
      const statuses = await prisma.report.findMany({
        where: { targetId: listingId },
        select: { status: true },
      });
      expect(statuses.every((r) => r.status === 'RESOLVED')).toBe(true);
      expect(await bell(reporter)).toContain('report.resolved');
      expect(await bell(reporter2)).toContain('report.resolved');

      const actions = (
        await prisma.auditLog.findMany({ where: { communityId } })
      ).map((a) => a.action);
      expect(actions).toEqual(
        expect.arrayContaining(['report.resolved', 'listing.removed']),
      );

      await http()
        .post(`${reports()}/${first}/resolve`)
        .set('Authorization', moderator.auth)
        .send({ resolution: 'again' })
        .expect(409);
    });

    it('removes a reported message and dismisses unfounded reports', async () => {
      const messageReport = (
        await prisma.report.findFirstOrThrow({ where: { targetId: messageId } })
      ).id;
      await http()
        .post(`${reports()}/${messageReport}/resolve`)
        .set('Authorization', moderator.auth)
        .send({ resolution: 'Scam attempt', removeContent: true })
        .expect(200);
      expect(
        (await prisma.message.findUniqueOrThrow({ where: { id: messageId } }))
          .deletedAt,
      ).not.toBeNull();

      const userReport = (
        await report(reporter, {
          targetType: 'USER',
          targetId: offender.id,
        }).expect(201)
      ).body.id;
      await http()
        .post(`${reports()}/${userReport}/resolve`)
        .set('Authorization', moderator.auth)
        .send({ resolution: 'x x x', removeContent: true })
        .expect(400);
      const dismissed = await http()
        .post(`${reports()}/${userReport}/dismiss`)
        .set('Authorization', moderator.auth)
        .send({})
        .expect(200);
      expect(dismissed.body.status).toBe('DISMISSED');
    });
  });

  describe('platform admin', () => {
    it('shows platform stats only to super admins', async () => {
      await http()
        .get('/api/v1/admin/stats')
        .set('Authorization', admin.auth)
        .expect(403);
      const stats = await http()
        .get('/api/v1/admin/stats')
        .set('Authorization', superAdmin.auth)
        .expect(200);
      expect(stats.body).toMatchObject({
        users: expect.any(Number),
        members: expect.any(Number),
        openSharePosts: expect.any(Number),
        loans: { byStatus: expect.any(Object), last30Days: expect.any(Number) },
      });
      expect(stats.body.loans.perDay).toHaveLength(30);
    });

    it('searches users and shows details', async () => {
      const found = await http()
        .get('/api/v1/admin/users?q=offend')
        .set('Authorization', superAdmin.auth)
        .expect(200);
      expect(found.body.items.map((u: { id: string }) => u.id)).toEqual([
        offender.id,
      ]);

      const detail = await http()
        .get(`/api/v1/admin/users/${offender.id}`)
        .set('Authorization', superAdmin.auth)
        .expect(200);
      expect(detail.body).toMatchObject({
        displayName: 'Offender',
        memberships: [
          expect.objectContaining({ role: 'MEMBER', status: 'ACTIVE' }),
        ],
        stats: { reportsAgainst: expect.any(Number) },
      });
      expect(detail.body.stats.reportsAgainst).toBeGreaterThanOrEqual(3);
    });

    it('suspends and reactivates accounts (audited)', async () => {
      await http()
        .patch(`/api/v1/admin/users/${offender.id}`)
        .set('Authorization', superAdmin.auth)
        .send({ status: 'SUSPENDED' })
        .expect(400); // reason required
      await http()
        .patch(`/api/v1/admin/users/${offender.id}`)
        .set('Authorization', superAdmin.auth)
        .send({ status: 'SUSPENDED', reason: 'Repeated scams' })
        .expect(200);
      const blocked = await http()
        .get('/api/v1/me')
        .set('Authorization', offender.auth)
        .expect(403);
      expect(blocked.body.code).toBe('ACCOUNT_SUSPENDED');

      await http()
        .patch(`/api/v1/admin/users/${offender.id}`)
        .set('Authorization', superAdmin.auth)
        .send({ status: 'ACTIVE', reason: 'Appeal accepted' })
        .expect(200);
      await http()
        .get('/api/v1/me')
        .set('Authorization', offender.auth)
        .expect(200);

      const self = await http()
        .patch(`/api/v1/admin/users/${superAdmin.id}`)
        .set('Authorization', superAdmin.auth)
        .send({ platformRole: 'USER', reason: 'oops' })
        .expect(409);
      expect(self.body.code).toBe('CANNOT_TARGET_SELF');

      const audit = await http()
        .get(`/api/v1/admin/audit-logs?action=user.&entityId=${offender.id}`)
        .set('Authorization', superAdmin.auth)
        .expect(200);
      expect(audit.body.items).toHaveLength(2);
      expect(audit.body.items[0]).toMatchObject({
        actor: { id: superAdmin.id },
        metadata: { reason: 'Appeal accepted' },
      });
    });

    it('never loses the last super admin, even when two demote each other at once', async () => {
      const second = await signUp(app, prisma, { platformRole: 'SUPER_ADMIN' });
      const results = await Promise.all([
        http()
          .patch(`/api/v1/admin/users/${second.id}`)
          .set('Authorization', superAdmin.auth)
          .send({ platformRole: 'USER', reason: 'cleanup' }),
        http()
          .patch(`/api/v1/admin/users/${superAdmin.id}`)
          .set('Authorization', second.auth)
          .send({ platformRole: 'USER', reason: 'cleanup' }),
      ]);
      const statuses = results.map((r) => r.status).sort((a, b) => a - b);
      // One wins; the other is refused (no super admin left, or the actor already lost the role).
      expect(statuses[0]).toBe(200);
      expect([403, 409]).toContain(statuses[1]);
      expect(
        await prisma.user.count({
          where: { platformRole: 'SUPER_ADMIN', status: 'ACTIVE' },
        }),
      ).toBeGreaterThanOrEqual(1);
      // Restore for the following tests.
      await prisma.user.update({
        where: { id: superAdmin.id },
        data: { platformRole: 'SUPER_ADMIN' },
      });
    });

    it('lists communities with their numbers', async () => {
      const res = await http()
        .get('/api/v1/admin/communities')
        .set('Authorization', superAdmin.auth)
        .expect(200);
      const bole = res.body.find((c: { id: string }) => c.id === communityId);
      expect(bole.stats).toMatchObject({
        members: 5,
        openReports: expect.any(Number),
      });
    });
  });

  describe('community dashboard', () => {
    it('gives community admins stats and their audit log', async () => {
      const stats = await http()
        .get(`/api/v1/communities/${communityId}/stats`)
        .set('Authorization', admin.auth)
        .expect(200);
      expect(stats.body).toMatchObject({ members: 5, pendingApplications: 0 });
      expect(stats.body).not.toHaveProperty('users');

      const audit = await http()
        .get(`/api/v1/communities/${communityId}/audit-logs`)
        .set('Authorization', admin.auth)
        .expect(200);
      expect(
        audit.body.items.every(
          (a: { communityId: string }) => a.communityId === communityId,
        ),
      ).toBe(true);

      await http()
        .get(`/api/v1/communities/${communityId}/stats`)
        .set('Authorization', moderator.auth)
        .expect(403);
    });
  });

  describe('platform settings', () => {
    it('validates per key and serves public values without sign-in', async () => {
      const all = await http()
        .get('/api/v1/admin/settings')
        .set('Authorization', superAdmin.auth)
        .expect(200);
      expect(
        all.body.find((s: { key: string }) => s.key === 'maintenance').value,
      ).toEqual({ enabled: false, message: null });

      await http()
        .put('/api/v1/admin/settings/maintenance')
        .set('Authorization', superAdmin.auth)
        .send({ value: { enabled: 'yes' } })
        .expect(400);
      const unknown = await http()
        .put('/api/v1/admin/settings/nope')
        .set('Authorization', superAdmin.auth)
        .send({ value: 1 })
        .expect(404);
      expect(unknown.body.code).toBe('SETTING_UNKNOWN');
      await http()
        .put('/api/v1/admin/settings/maintenance')
        .set('Authorization', admin.auth)
        .send({ value: {} })
        .expect(403);

      await http()
        .put('/api/v1/admin/settings/maintenance')
        .set('Authorization', superAdmin.auth)
        .send({
          value: {
            enabled: true,
            message: { en: 'Upgrade tonight 22:00', am: 'ዛሬ ማታ 4:00 ማሻሻያ' },
          },
        })
        .expect(200);

      const publicSettings = await http()
        .get('/api/v1/settings/public')
        .expect(200);
      expect(publicSettings.body).toEqual({
        maintenance: {
          enabled: true,
          message: { en: 'Upgrade tonight 22:00', am: 'ዛሬ ማታ 4:00 ማሻሻያ' },
        },
        supportContact: { email: null, phone: null },
        minAppVersion: { ios: null, android: null },
      });
    });
  });
});
