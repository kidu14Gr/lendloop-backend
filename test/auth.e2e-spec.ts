import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RequestContext } from '../src/common/context/request-context.js';
import type { User } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { CurrentUser } from '../src/modules/auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../src/modules/auth/decorators/require-permissions.decorator.js';
import { Permission } from '../src/modules/auth/permissions.js';
import { createTestApp } from './utils/create-test-app.js';
import {
  bearer,
  fakeClerkUser,
  fakeIdentityProvider,
  signClerkWebhook,
} from './utils/fake-auth.js';
import { resetDatabase } from './utils/test-database.js';

/** Test-only routes protected the way feature routes will be. */
@Controller('auth-probe')
class AuthProbeController {
  @Get('whoami')
  whoami(@CurrentUser() user: User) {
    return { id: user.id, locale: RequestContext.locale };
  }

  @Get('platform')
  @RequirePermissions(Permission.PLATFORM_SETTINGS_MANAGE)
  platform() {
    return { ok: true };
  }

  @Get('communities/:communityId/browse')
  @RequirePermissions(Permission.COMMUNITY_READ)
  browse() {
    return { ok: true };
  }

  @Get('communities/:communityId/approve')
  @RequirePermissions(Permission.MEMBERS_APPROVE)
  approve() {
    return { ok: true };
  }
}

describe('Identity, roles and permissions (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  /** Creates the account through the API (first request) and returns it. */
  async function signUp(overrides: Parameters<typeof fakeClerkUser>[0] = {}) {
    const profile = fakeClerkUser(overrides);
    await http()
      .get('/api/v1/me')
      .set('Authorization', bearer(profile.externalId))
      .expect(200);
    const user = await prisma.user.findUniqueOrThrow({
      where: { clerkId: profile.externalId },
    });
    return { profile, user, auth: bearer(profile.externalId) };
  }

  beforeAll(async () => {
    app = await createTestApp({ controllers: [AuthProbeController] });
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('authentication', () => {
    it('rejects requests without a token', async () => {
      const res = await http().get('/api/v1/me').expect(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
    });

    it('rejects invalid tokens', async () => {
      const res = await http()
        .get('/api/v1/me')
        .set('Authorization', 'Bearer not-a-real-token')
        .expect(401);
      expect(res.body.code).toBe('UNAUTHORIZED');
    });

    it('keeps health probes public', async () => {
      await http().get('/health/live').expect(200);
    });
  });

  describe('account provisioning', () => {
    it('creates the account on the first request (before any webhook)', async () => {
      const profile = fakeClerkUser({
        firstName: 'Abebe',
        lastName: 'Kebede',
      });
      const res = await http()
        .get('/api/v1/me')
        .set('Authorization', bearer(profile.externalId))
        .expect(200);

      expect(res.body).toMatchObject({
        email: profile.email,
        displayName: 'Abebe Kebede',
        locale: 'en',
        platformRole: 'USER',
        permissions: [],
        memberships: [],
      });
    });

    it('is idempotent under concurrent first requests', async () => {
      const profile = fakeClerkUser();
      const results = await Promise.all(
        [1, 2, 3].map(() =>
          http()
            .get('/api/v1/me')
            .set('Authorization', bearer(profile.externalId)),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(
        await prisma.user.count({ where: { clerkId: profile.externalId } }),
      ).toBe(1);
    });

    it('supports phone-only sign-ups', async () => {
      const profile = fakeClerkUser({ email: null, phone: '+251911000111' });
      const res = await http()
        .get('/api/v1/me')
        .set('Authorization', bearer(profile.externalId))
        .expect(200);
      expect(res.body).toMatchObject({ email: null, phone: '+251911000111' });
    });

    it('refuses an account with neither email nor phone', async () => {
      const profile = fakeClerkUser({ email: null, phone: null });
      const res = await http()
        .get('/api/v1/me')
        .set('Authorization', bearer(profile.externalId))
        .expect(422);
      expect(res.body.code).toBe('CONTACT_REQUIRED');
    });

    it('reports 503 when Clerk is unreachable for a new account', async () => {
      const profile = fakeClerkUser();
      fakeIdentityProvider.unavailable = true;
      try {
        const res = await http()
          .get('/api/v1/me')
          .set('Authorization', bearer(profile.externalId))
          .expect(503);
        expect(res.body.code).toBe('IDENTITY_PROVIDER_UNAVAILABLE');
      } finally {
        fakeIdentityProvider.unavailable = false;
      }
    });

    it.each([
      ['SUSPENDED', 'ACCOUNT_SUSPENDED'],
      ['BANNED', 'ACCOUNT_BANNED'],
    ] as const)('blocks %s accounts', async (status, code) => {
      const { user, auth } = await signUp();
      await prisma.user.update({ where: { id: user.id }, data: { status } });
      const res = await http().get('/api/v1/me').set('Authorization', auth);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(code);
    });
  });

  describe('profile and language', () => {
    it('updates display name, bio and saved language', async () => {
      const { auth } = await signUp();
      const res = await http()
        .patch('/api/v1/me')
        .set('Authorization', auth)
        .send({ displayName: 'Almaz', bio: 'Happy to lend', locale: 'am' })
        .expect(200);
      expect(res.body).toMatchObject({
        displayName: 'Almaz',
        bio: 'Happy to lend',
        locale: 'am',
      });
    });

    it('rejects fields owned by Clerk and empty updates', async () => {
      const { auth } = await signUp();
      await http()
        .patch('/api/v1/me')
        .set('Authorization', auth)
        .send({ email: 'hijack@example.com' })
        .expect(400);
      await http()
        .patch('/api/v1/me')
        .set('Authorization', auth)
        .send({})
        .expect(400);
    });

    it('uses the saved language unless the client chooses one', async () => {
      const { user, auth } = await signUp();
      await prisma.user.update({
        where: { id: user.id },
        data: { locale: 'am' },
      });

      const saved = await http()
        .get('/api/v1/auth-probe/whoami')
        .set('Authorization', auth)
        .expect(200);
      expect(saved.body.locale).toBe('am');
      expect(saved.headers['content-language']).toBe('am');

      const chosen = await http()
        .get('/api/v1/auth-probe/whoami')
        .set('Authorization', auth)
        .set('Accept-Language', 'en')
        .expect(200);
      expect(chosen.body.locale).toBe('en');
      expect(chosen.headers['content-language']).toBe('en');
    });
  });

  describe('permissions', () => {
    let communityId: string;

    beforeAll(async () => {
      const community = await prisma.community.create({
        data: { name: 'Bole Neighbors', slug: 'bole-permissions' },
      });
      communityId = community.id;
    });

    const join = (
      userId: string,
      role: 'MEMBER' | 'MODERATOR' | 'ADMIN',
      status: 'PENDING' | 'ACTIVE' | 'SUSPENDED',
    ) =>
      prisma.membership.create({ data: { userId, communityId, role, status } });

    it('allows platform routes only to SUPER_ADMIN', async () => {
      const { auth } = await signUp();
      const res = await http()
        .get('/api/v1/auth-probe/platform')
        .set('Authorization', auth)
        .expect(403);
      expect(res.body).toMatchObject({
        code: 'FORBIDDEN',
        params: { missing: ['platform.settings.manage'] },
      });

      const admin = await signUp();
      await prisma.user.update({
        where: { id: admin.user.id },
        data: { platformRole: 'SUPER_ADMIN' },
      });
      await http()
        .get('/api/v1/auth-probe/platform')
        .set('Authorization', admin.auth)
        .expect(200);
    });

    it('rejects non-members and pending members', async () => {
      const outsider = await signUp();
      const res = await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/browse`)
        .set('Authorization', outsider.auth)
        .expect(403);
      expect(res.body).toMatchObject({
        code: 'NOT_COMMUNITY_MEMBER',
        params: { membershipStatus: null },
      });

      const pending = await signUp();
      await join(pending.user.id, 'MEMBER', 'PENDING');
      const pendingRes = await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/browse`)
        .set('Authorization', pending.auth)
        .expect(403);
      expect(pendingRes.body.params).toEqual({ membershipStatus: 'PENDING' });
    });

    it('maps community roles to permissions', async () => {
      const member = await signUp();
      await join(member.user.id, 'MEMBER', 'ACTIVE');
      await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/browse`)
        .set('Authorization', member.auth)
        .expect(200);
      await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/approve`)
        .set('Authorization', member.auth)
        .expect(403);

      const admin = await signUp();
      await join(admin.user.id, 'ADMIN', 'ACTIVE');
      await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/approve`)
        .set('Authorization', admin.auth)
        .expect(200);

      const me = await http()
        .get('/api/v1/me')
        .set('Authorization', admin.auth)
        .expect(200);
      expect(me.body.memberships).toEqual([
        expect.objectContaining({
          community: expect.objectContaining({ id: communityId }),
          role: 'ADMIN',
          status: 'ACTIVE',
          permissions: expect.arrayContaining(['members.approve']),
        }),
      ]);
    });

    it('lets SUPER_ADMIN act in any community', async () => {
      const support = await signUp();
      await prisma.user.update({
        where: { id: support.user.id },
        data: { platformRole: 'SUPER_ADMIN' },
      });
      await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/approve`)
        .set('Authorization', support.auth)
        .expect(200);
    });

    it('returns 404 for a malformed community id', async () => {
      const { auth } = await signUp();
      await http()
        .get('/api/v1/auth-probe/communities/not-a-uuid/browse')
        .set('Authorization', auth)
        .expect(404);
    });
  });

  describe('Clerk webhooks', () => {
    const clerkUserJson = (
      id: string,
      updatedAt: number,
      firstName: string,
    ) => ({
      id,
      object: 'user',
      email_addresses: [{ id: 'idn_1', email_address: `${id}@Example.com` }],
      primary_email_address_id: 'idn_1',
      phone_numbers: [],
      primary_phone_number_id: null,
      first_name: firstName,
      last_name: 'Tesfaye',
      username: null,
      image_url: null,
      updated_at: updatedAt,
    });

    const send = (event: object, headers?: Record<string, string>) => {
      const body = JSON.stringify(event);
      return http()
        .post('/api/v1/webhooks/clerk')
        .set(headers ?? signClerkWebhook(body))
        .send(body);
    };

    it('creates, updates (in order only) and anonymizes users', async () => {
      const id = 'user_webhook_1';

      await send({
        type: 'user.created',
        data: clerkUserJson(id, 1000, 'Sara'),
      }).expect(204);
      let user = await prisma.user.findUniqueOrThrow({
        where: { clerkId: id },
      });
      expect(user).toMatchObject({
        email: `${id}@example.com`,
        firstName: 'Sara',
        displayName: 'Sara Tesfaye',
      });

      // The user renames themselves in LendLoop; Clerk updates must not undo it.
      await prisma.user.update({
        where: { id: user.id },
        data: { displayName: 'Sari' },
      });

      await send({
        type: 'user.updated',
        data: clerkUserJson(id, 3000, 'Sarah'),
      }).expect(204);
      // A stale event delivered late is ignored.
      await send({
        type: 'user.updated',
        data: clerkUserJson(id, 2000, 'Old'),
      }).expect(204);
      user = await prisma.user.findUniqueOrThrow({ where: { clerkId: id } });
      expect(user).toMatchObject({ firstName: 'Sarah', displayName: 'Sari' });

      await send({
        type: 'user.deleted',
        data: { id, object: 'user', deleted: true },
      }).expect(204);
      user = await prisma.user.findUniqueOrThrow({ where: { clerkId: id } });
      expect(user).toMatchObject({
        email: null,
        firstName: null,
        displayName: 'Deleted user',
      });
      expect(user.deletedAt).not.toBeNull();

      // Deleted accounts stay deleted, even if an old event is replayed.
      await send({
        type: 'user.updated',
        data: clerkUserJson(id, 9000, 'Back'),
      }).expect(204);
      const res = await http()
        .get('/api/v1/me')
        .set('Authorization', bearer(id))
        .expect(403);
      expect(res.body.code).toBe('ACCOUNT_DELETED');
    });

    it('rejects bad signatures', async () => {
      const event = {
        type: 'user.created',
        data: clerkUserJson('user_forged', 1, 'X'),
      };
      const res = await send(
        event,
        signClerkWebhook(
          JSON.stringify(event),
          `whsec_${Buffer.from('wrong-secret-wrong-secret').toString('base64')}`,
        ),
      ).expect(400);
      expect(res.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
      expect(
        await prisma.user.count({ where: { clerkId: 'user_forged' } }),
      ).toBe(0);
    });

    it('rejects replayed old deliveries', async () => {
      const event = {
        type: 'user.created',
        data: clerkUserJson('user_replay', 1, 'X'),
      };
      const body = JSON.stringify(event);
      const oneHourAgo = Math.floor(Date.now() / 1000) - 3600;
      await send(event, signClerkWebhook(body, undefined, oneHourAgo)).expect(
        400,
      );
    });

    it('acknowledges events it does not handle', async () => {
      await send({ type: 'session.created', data: {} }).expect(204);
    });
  });
});
