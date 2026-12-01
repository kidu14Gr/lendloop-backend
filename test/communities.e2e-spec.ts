import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { addMember, signUp, type TestAccount } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { resetDatabase } from './utils/test-database.js';

describe('Communities and membership approval (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let superAdmin: TestAccount;
  const http = () => request(app.getHttpServer());

  /** Creates a community as the platform admin and returns its id. */
  async function createCommunity(slug: string, body: object = {}) {
    const res = await http()
      .post('/api/v1/communities')
      .set('Authorization', superAdmin.auth)
      .send({ name: `Community ${slug}`, slug, ...body })
      .expect(201);
    return res.body.id as string;
  }

  const apply = (
    account: TestAccount,
    communityId: string,
    body: object = {},
  ) =>
    http()
      .post(`/api/v1/communities/${communityId}/memberships`)
      .set('Authorization', account.auth)
      .send({ addressLine: 'Bole, House 12', ...body });

  const act = (
    actor: TestAccount,
    communityId: string,
    membershipId: string,
    action: 'approve' | 'reject' | 'suspend' | 'reinstate',
    body: object = {},
  ) =>
    http()
      .post(
        `/api/v1/communities/${communityId}/memberships/${membershipId}/${action}`,
      )
      .set('Authorization', actor.auth)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
    superAdmin = await signUp(app, prisma, { platformRole: 'SUPER_ADMIN' });
  });

  afterAll(async () => {
    await app.close();
  });

  describe('communities', () => {
    it('only platform admins can create communities', async () => {
      const user = await signUp(app, prisma);
      const res = await http()
        .post('/api/v1/communities')
        .set('Authorization', user.auth)
        .send({ name: 'Nope', slug: 'nope' })
        .expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });

    it('creates a community with Ethiopian defaults', async () => {
      const res = await http()
        .post('/api/v1/communities')
        .set('Authorization', superAdmin.auth)
        .send({ name: 'Bole Neighbors', slug: 'bole', city: 'Addis Ababa' })
        .expect(201);
      expect(res.body).toMatchObject({
        slug: 'bole',
        country: 'ET',
        timezone: 'Africa/Addis_Ababa',
        currency: 'ETB',
        defaultLocale: 'en',
        supportedLocales: ['en', 'am'],
        isActive: true,
        memberCount: 0,
        settings: { requireInviteCode: false, sharePostLifetimeHours: 72 },
      });

      const audit = await prisma.auditLog.findFirst({
        where: { entityId: res.body.id, action: 'community.created' },
      });
      expect(audit?.actorId).toBe(superAdmin.id);
    });

    it('rejects duplicate slugs and invalid values', async () => {
      await createCommunity('dup-slug');
      const dup = await http()
        .post('/api/v1/communities')
        .set('Authorization', superAdmin.auth)
        .send({ name: 'Again', slug: 'dup-slug' })
        .expect(409);
      expect(dup.body.code).toBe('SLUG_TAKEN');

      const invalid = await http()
        .post('/api/v1/communities')
        .set('Authorization', superAdmin.auth)
        .send({ name: 'X', slug: 'Bad Slug', timezone: 'Mars/Base' })
        .expect(400);
      expect(
        invalid.body.details.map((d: { field: string }) => d.field).sort(),
      ).toEqual(['name', 'slug', 'timezone']);
    });

    it('lets any signed-in user browse communities', async () => {
      const id = await createCommunity('browse-me');
      const user = await signUp(app, prisma);
      await http()
        .get(`/api/v1/communities/${id}`)
        .set('Authorization', user.auth)
        .expect(200);
      const bySlug = await http()
        .get('/api/v1/communities/by-slug/browse-me')
        .set('Authorization', user.auth)
        .expect(200);
      expect(bySlug.body.id).toBe(id);

      const page = await http()
        .get('/api/v1/communities?limit=1')
        .set('Authorization', user.auth)
        .expect(200);
      expect(page.body.items).toHaveLength(1);
      expect(page.body.nextCursor).toEqual(expect.any(String));
    });

    it('community admins edit details and settings, but not isActive', async () => {
      const id = await createCommunity('editable');
      const admin = await signUp(app, prisma);
      await addMember(prisma, id, admin.id, 'ADMIN');

      const res = await http()
        .patch(`/api/v1/communities/${id}`)
        .set('Authorization', admin.auth)
        .send({
          description: 'Friendly street',
          settings: { requireInviteCode: true },
        })
        .expect(200);
      expect(res.body).toMatchObject({
        description: 'Friendly street',
        settings: { requireInviteCode: true, sharePostLifetimeHours: 72 },
        memberCount: 1,
      });

      const close = await http()
        .patch(`/api/v1/communities/${id}`)
        .set('Authorization', admin.auth)
        .send({ isActive: false })
        .expect(403);
      expect(close.body.code).toBe('FORBIDDEN');

      const member = await signUp(app, prisma);
      await addMember(prisma, id, member.id);
      await http()
        .patch(`/api/v1/communities/${id}`)
        .set('Authorization', member.auth)
        .send({ description: 'hijacked' })
        .expect(403);
    });
  });

  describe('application → approval', () => {
    let communityId: string;
    let admin: TestAccount;
    let moderator: TestAccount;

    beforeAll(async () => {
      communityId = await createCommunity('approval-flow');
      admin = await signUp(app, prisma);
      moderator = await signUp(app, prisma);
      await addMember(prisma, communityId, admin.id, 'ADMIN');
      await addMember(prisma, communityId, moderator.id, 'MODERATOR');
    });

    it('applies, waits, gets approved, and gains member permissions', async () => {
      const applicant = await signUp(app, prisma);
      const applied = await apply(applicant, communityId, {
        applicantNote: 'Next to the school',
      }).expect(201);
      expect(applied.body).toMatchObject({ status: 'PENDING', role: 'MEMBER' });

      // Pending: no access yet, and can't apply twice.
      const blocked = await http()
        .get(`/api/v1/communities/${communityId}/memberships`)
        .set('Authorization', applicant.auth)
        .expect(403);
      expect(blocked.body).toMatchObject({
        code: 'NOT_COMMUNITY_MEMBER',
        params: { membershipStatus: 'PENDING' },
      });
      const twice = await apply(applicant, communityId).expect(409);
      expect(twice.body.code).toBe('MEMBERSHIP_PENDING');

      // Admin sees the queue with private details.
      const queue = await http()
        .get(`/api/v1/communities/${communityId}/memberships?status=PENDING`)
        .set('Authorization', admin.auth)
        .expect(200);
      expect(queue.body.items).toEqual([
        expect.objectContaining({
          id: applied.body.id,
          addressLine: 'Bole, House 12',
          applicantNote: 'Next to the school',
          user: expect.objectContaining({ email: expect.any(String) }),
        }),
      ]);

      const approved = await act(
        admin,
        communityId,
        applied.body.id,
        'approve',
      ).expect(200);
      expect(approved.body).toMatchObject({ status: 'ACTIVE' });

      const me = await http()
        .get('/api/v1/me')
        .set('Authorization', applicant.auth)
        .expect(200);
      expect(me.body.memberships).toEqual([
        expect.objectContaining({
          status: 'ACTIVE',
          role: 'MEMBER',
          permissions: expect.arrayContaining([
            'community.read',
            'listings.create',
          ]),
        }),
      ]);

      const again = await act(
        admin,
        communityId,
        applied.body.id,
        'approve',
      ).expect(409);
      expect(again.body).toMatchObject({
        code: 'MEMBERSHIP_INVALID_TRANSITION',
        params: { action: 'approve', status: 'ACTIVE' },
      });

      const audit = await prisma.auditLog.findFirst({
        where: { entityId: applied.body.id, action: 'membership.approved' },
      });
      expect(audit).toMatchObject({ actorId: admin.id, communityId });
    });

    it('hides contact details and address from moderators', async () => {
      const applicant = await signUp(app, prisma);
      await apply(applicant, communityId).expect(201);
      const res = await http()
        .get(`/api/v1/communities/${communityId}/memberships?status=PENDING`)
        .set('Authorization', moderator.auth)
        .expect(200);
      const item = res.body.items.find(
        (m: { user: { id: string } }) => m.user.id === applicant.id,
      );
      expect(item).toBeDefined();
      expect(item).not.toHaveProperty('addressLine');
      expect(item.user).not.toHaveProperty('email');

      // ...and moderators can't approve.
      await act(moderator, communityId, item.id, 'approve').expect(403);
    });

    it('rejects with a reason; the applicant may apply again', async () => {
      const applicant = await signUp(app, prisma);
      const applied = await apply(applicant, communityId).expect(201);
      await act(admin, communityId, applied.body.id, 'reject', {
        reason: 'Address is outside the neighborhood',
      }).expect(200);

      const mine = await http()
        .get(`/api/v1/communities/${communityId}/memberships/me`)
        .set('Authorization', applicant.auth)
        .expect(200);
      expect(mine.body).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'Address is outside the neighborhood',
      });

      const reapplied = await apply(applicant, communityId, {
        addressLine: 'Bole, House 40',
      }).expect(201);
      expect(reapplied.body).toMatchObject({
        id: applied.body.id,
        status: 'PENDING',
        rejectionReason: null,
      });
    });

    it('lets only one of two simultaneous approvals win', async () => {
      const applicant = await signUp(app, prisma);
      const applied = await apply(applicant, communityId).expect(201);
      const results = await Promise.all([
        act(admin, communityId, applied.body.id, 'approve'),
        act(superAdmin, communityId, applied.body.id, 'approve'),
      ]);
      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
    });

    it('suspends and reinstates members', async () => {
      const member = await signUp(app, prisma);
      const membershipId = await addMember(prisma, communityId, member.id);

      await act(admin, communityId, membershipId, 'suspend', {
        reason: 'Spam',
      }).expect(200);
      const blocked = await http()
        .get(`/api/v1/communities/${communityId}/memberships`)
        .set('Authorization', member.auth)
        .expect(403);
      expect(blocked.body.params).toEqual({ membershipStatus: 'SUSPENDED' });
      const reapply = await apply(member, communityId).expect(403);
      expect(reapply.body.code).toBe('MEMBERSHIP_SUSPENDED');

      await act(admin, communityId, membershipId, 'reinstate').expect(200);
      await http()
        .get(`/api/v1/communities/${communityId}/memberships/me`)
        .set('Authorization', member.auth)
        .expect(200)
        .expect((res) => expect(res.body.status).toBe('ACTIVE'));
    });

    it('rejects membership ids from another community', async () => {
      const otherId = await createCommunity('other-community');
      const outsider = await signUp(app, prisma);
      const applied = await apply(outsider, otherId).expect(201);
      await act(admin, communityId, applied.body.id, 'approve').expect(404);
    });
  });

  describe('roles and the last admin', () => {
    it('always keeps at least one admin', async () => {
      const communityId = await createCommunity('last-admin');
      const first = await signUp(app, prisma);
      const firstMembership = await addMember(
        prisma,
        communityId,
        first.id,
        'ADMIN',
      );

      const leave = await http()
        .delete(`/api/v1/communities/${communityId}/memberships/me`)
        .set('Authorization', first.auth)
        .expect(409);
      expect(leave.body.code).toBe('LAST_ADMIN');

      const self = await http()
        .patch(
          `/api/v1/communities/${communityId}/memberships/${firstMembership}/role`,
        )
        .set('Authorization', first.auth)
        .send({ role: 'MEMBER' })
        .expect(409);
      expect(self.body.code).toBe('CANNOT_TARGET_SELF');

      // Even a platform admin can't remove the last admin.
      const demote = await http()
        .patch(
          `/api/v1/communities/${communityId}/memberships/${firstMembership}/role`,
        )
        .set('Authorization', superAdmin.auth)
        .send({ role: 'MEMBER' })
        .expect(409);
      expect(demote.body.code).toBe('LAST_ADMIN');

      // Promote a second admin, then the first can step down.
      const second = await signUp(app, prisma);
      const secondMembership = await addMember(prisma, communityId, second.id);
      await http()
        .patch(
          `/api/v1/communities/${communityId}/memberships/${secondMembership}/role`,
        )
        .set('Authorization', first.auth)
        .send({ role: 'ADMIN' })
        .expect(200)
        .expect((res) => expect(res.body.role).toBe('ADMIN'));

      await http()
        .delete(`/api/v1/communities/${communityId}/memberships/me`)
        .set('Authorization', first.auth)
        .expect(204);
    });
  });

  describe('invite codes', () => {
    let communityId: string;
    let admin: TestAccount;

    beforeAll(async () => {
      communityId = await createCommunity('invite-only', {
        settings: { requireInviteCode: true },
      });
      admin = await signUp(app, prisma);
      await addMember(prisma, communityId, admin.id, 'ADMIN');
    });

    const createCode = (body: object = {}) =>
      http()
        .post(`/api/v1/communities/${communityId}/invite-codes`)
        .set('Authorization', admin.auth)
        .send(body);

    it('requires a valid code when the community is invite-only', async () => {
      const user = await signUp(app, prisma);
      const missing = await apply(user, communityId).expect(422);
      expect(missing.body.code).toBe('INVITE_CODE_REQUIRED');
      const wrong = await apply(user, communityId, {
        inviteCode: 'NOPE2345',
      }).expect(422);
      expect(wrong.body.code).toBe('INVITE_CODE_INVALID');
    });

    it('accepts a code as typed by people and enforces max uses', async () => {
      const code = await createCode({ maxUses: 1 }).expect(201);
      expect(code.body).toMatchObject({
        maxUses: 1,
        usedCount: 0,
        state: 'ACTIVE',
      });
      const typed = `${code.body.code.slice(0, 4).toLowerCase()}-${code.body.code.slice(4)}`;

      const first = await signUp(app, prisma);
      await apply(first, communityId, { inviteCode: typed }).expect(201);

      const second = await signUp(app, prisma);
      const usedUp = await apply(second, communityId, {
        inviteCode: code.body.code,
      }).expect(422);
      expect(usedUp.body.code).toBe('INVITE_CODE_INVALID');

      const list = await http()
        .get(
          `/api/v1/communities/${communityId}/invite-codes?includeInactive=true`,
        )
        .set('Authorization', admin.auth)
        .expect(200);
      expect(
        list.body.find((c: { id: string }) => c.id === code.body.id),
      ).toMatchObject({
        usedCount: 1,
        state: 'USED_UP',
      });
    });

    it('never exceeds max uses under concurrency', async () => {
      const code = await createCode({ maxUses: 2 }).expect(201);
      const users = await Promise.all(
        [1, 2, 3, 4].map(() => signUp(app, prisma)),
      );
      const results = await Promise.all(
        users.map((u) => apply(u, communityId, { inviteCode: code.body.code })),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(2);
      const stored = await prisma.inviteCode.findUniqueOrThrow({
        where: { id: code.body.id },
      });
      expect(stored.usedCount).toBe(2);
    });

    it('revokes codes and rejects codes from other communities', async () => {
      const code = await createCode().expect(201);
      await http()
        .delete(
          `/api/v1/communities/${communityId}/invite-codes/${code.body.id}`,
        )
        .set('Authorization', admin.auth)
        .expect(204);
      const active = await http()
        .get(`/api/v1/communities/${communityId}/invite-codes`)
        .set('Authorization', admin.auth)
        .expect(200);
      expect(active.body.map((c: { id: string }) => c.id)).not.toContain(
        code.body.id,
      );

      const user = await signUp(app, prisma);
      await apply(user, communityId, { inviteCode: code.body.code }).expect(
        422,
      );

      // A valid code of this community can't be used to join another one.
      const fresh = await createCode().expect(201);
      const otherId = await createCommunity('invite-other');
      await apply(user, otherId, { inviteCode: fresh.body.code }).expect(422);
    });

    it('is managed by admins only', async () => {
      const member = await signUp(app, prisma);
      await addMember(prisma, communityId, member.id);
      await http()
        .post(`/api/v1/communities/${communityId}/invite-codes`)
        .set('Authorization', member.auth)
        .send({})
        .expect(403);
    });
  });
});
