import { Controller, Get } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RequestContext } from '../src/common/context/request-context.js';
import type { User } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { RateLimiter } from '../src/infra/rate-limit/rate-limiter.service.js';
import { RedisService } from '../src/infra/redis/redis.service.js';
import { CurrentUser } from '../src/modules/auth/decorators/current-user.decorator.js';
import { RequirePermissions } from '../src/modules/auth/decorators/require-permissions.decorator.js';
import { Permission } from '../src/modules/auth/permissions.js';
import { addMember, signUp } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { codeFrom, fakeSms } from './utils/fake-auth.js';
import { fakeEmail } from './utils/fake-notifications.js';
import { resetDatabase } from './utils/test-database.js';

/** Test-only routes protected the way feature routes are. */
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

  @Get('communities/:communityId/approve')
  @RequirePermissions(Permission.MEMBERS_APPROVE)
  approve() {
    return { ok: true };
  }
}

const PASSWORD = 'Bole-coffee-2026';
let counter = 0;
const uniqueEmail = () => `neighbor${Date.now()}${counter++}@example.com`;
const uniquePhone = () =>
  `09${String(10_000_000 + Math.floor(Math.random() * 89_999_999)).slice(0, 8)}`;

/** Cookies from a response, as a header value for the next request. */
function cookiesOf(res: request.Response): string[] {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return (raw ?? []).map((c) => c.split(';')[0]!);
}

describe('Authentication (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  /** Full email sign-up → verify; returns the auth response and cookies. */
  async function registerByEmail(email = uniqueEmail(), password = PASSWORD) {
    const signUpRes = await http()
      .post('/api/v1/auth/sign-up')
      .send({ method: 'email', email, password, displayName: 'Almaz Bekele' })
      .expect(201);
    const code = codeFrom(fakeEmail.sent.at(-1)?.text);
    const verified = await http()
      .post('/api/v1/auth/verify')
      .send({ verificationId: signUpRes.body.verificationId, code })
      .expect(200);
    return {
      email,
      password,
      body: verified.body,
      cookies: cookiesOf(verified),
      auth: `Bearer ${verified.body.accessToken}`,
    };
  }

  beforeAll(async () => {
    app = await createTestApp({ controllers: [AuthProbeController] });
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('sign up with email', () => {
    it('sends a code, verifies it and signs in with secure cookies', async () => {
      const email = uniqueEmail();
      const res = await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'email',
          email: email.toUpperCase(),
          password: PASSWORD,
          displayName: 'Almaz Bekele',
        })
        .expect(201);
      expect(res.body).toMatchObject({
        channel: 'EMAIL',
        destination: expect.stringContaining('@example.com'),
        resendAfterSeconds: 60,
      });
      expect(res.body.destination).not.toBe(email);
      const mail = fakeEmail.sent.at(-1)!;
      expect(mail.to).toBe(email);
      expect(mail.subject).toMatch(/Your LendLoop code: \d{6}/);

      const wrong = await http()
        .post('/api/v1/auth/verify')
        .send({ verificationId: res.body.verificationId, code: '000000' })
        .expect(422);
      expect(wrong.body).toMatchObject({
        code: 'VERIFICATION_INVALID',
        params: { reason: 'wrong', attemptsLeft: 4 },
      });

      const verified = await http()
        .post('/api/v1/auth/verify')
        .send({
          verificationId: res.body.verificationId,
          code: codeFrom(mail.text),
        })
        .expect(200);
      expect(verified.body).toMatchObject({
        accessToken: expect.any(String),
        user: { email, displayName: 'Almaz Bekele' },
      });
      expect(verified.body).not.toHaveProperty('refreshToken');
      const setCookie = (
        verified.headers['set-cookie'] as unknown as string[]
      ).join('\n');
      expect(setCookie).toMatch(
        /ll_refresh=[^;]+;.*Path=\/api\/v1\/auth;.*HttpOnly/i,
      );
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).toMatch(/ll_session=1/);

      // The code is single-use.
      await http()
        .post('/api/v1/auth/verify')
        .send({
          verificationId: res.body.verificationId,
          code: codeFrom(mail.text),
        })
        .expect(422);

      const me = await http()
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${verified.body.accessToken}`)
        .expect(200);
      expect(me.body).toMatchObject({
        emailVerified: true,
        phoneVerified: false,
        hasPassword: true,
      });
    });

    it('refuses existing accounts, weak and short passwords', async () => {
      const { email } = await registerByEmail();
      const exists = await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'email',
          email,
          password: PASSWORD,
          displayName: 'X Y',
        })
        .expect(409);
      expect(exists.body.code).toBe('ACCOUNT_EXISTS');

      const weak = await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'email',
          email: uniqueEmail(),
          password: 'password123',
          displayName: 'X Y',
        })
        .expect(422);
      expect(weak.body).toMatchObject({
        code: 'PASSWORD_TOO_WEAK',
        params: { reason: 'common' },
      });
      await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'email',
          email: uniqueEmail(),
          password: 'short',
          displayName: 'X Y',
        })
        .expect(400);
    });

    it('stores the password as an argon2id hash, never in clear', async () => {
      const { email } = await registerByEmail();
      const user = await prisma.user.findFirstOrThrow({ where: { email } });
      expect(user.passwordHash).toMatch(/^\$argon2id\$/);
      expect(user.passwordHash).not.toContain(PASSWORD);
      const codes = await prisma.verificationCode.findMany({
        where: { userId: user.id },
      });
      expect(codes.every((c) => /^[0-9a-f]{64}$/.test(c.codeHash))).toBe(true);
    });

    it('limits code resends (60 s cooldown)', async () => {
      const res = await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'email',
          email: uniqueEmail(),
          password: PASSWORD,
          displayName: 'X Y',
        })
        .expect(201);
      const tooSoon = await http()
        .post('/api/v1/auth/resend')
        .send({ verificationId: res.body.verificationId })
        .expect(429);
      expect(tooSoon.body).toMatchObject({
        code: 'TOO_MANY_ATTEMPTS',
        params: { retryAfterSeconds: expect.any(Number) },
      });
    });
  });

  describe('sign up with phone', () => {
    it('accepts local Ethiopian formats and verifies by SMS', async () => {
      const local = uniquePhone();
      const res = await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'phone',
          phone: local,
          password: PASSWORD,
          displayName: 'Dawit Haile',
          locale: 'am',
        })
        .expect(201);
      expect(res.body).toMatchObject({
        channel: 'SMS',
        destination: expect.stringMatching(/^\+251 9•• ••• •\d\d$/),
      });
      const sms = fakeSms.sent.at(-1)!;
      expect(sms.to).toBe(`+251${local.slice(1)}`);
      expect(sms.body).toMatch(/የLendLoop ማረጋገጫ ኮድዎ \d{6} ነው/); // Amharic, as requested

      const verified = await http()
        .post('/api/v1/auth/verify')
        .send({
          verificationId: res.body.verificationId,
          code: codeFrom(sms.body),
        })
        .expect(200);
      expect(verified.body.user).toMatchObject({
        phone: `+251${local.slice(1)}`,
        email: null,
        locale: 'am',
      });

      // Sign in with the phone written another way.
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: `+251 ${local.slice(1)}`, password: PASSWORD })
        .expect(200);
    });

    it('rejects invalid phone numbers', async () => {
      const res = await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'phone',
          phone: '0111234567',
          password: PASSWORD,
          displayName: 'X Y',
        })
        .expect(400);
      expect(res.body.details).toEqual([
        expect.objectContaining({ field: 'phone' }),
      ]);
    });
  });

  describe('sign in', () => {
    it('signs in, and refuses wrong passwords and unknown accounts the same way', async () => {
      const { email } = await registerByEmail();
      const ok = await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: email, password: PASSWORD })
        .expect(200);
      expect(ok.body.accessToken).toEqual(expect.any(String));

      const wrong = await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: email, password: 'Wrong-pass-123' })
        .expect(401);
      const unknown = await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: 'nobody@example.com', password: PASSWORD })
        .expect(401);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
      expect(unknown.body.code).toBe('INVALID_CREDENTIALS');
      expect(wrong.body.message).toBe(unknown.body.message);
    });

    it('points unverified accounts to their code', async () => {
      const email = uniqueEmail();
      const signUpRes = await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'email',
          email,
          password: PASSWORD,
          displayName: 'X Y',
        })
        .expect(201);
      const res = await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: email, password: PASSWORD })
        .expect(403);
      expect(res.body).toMatchObject({
        code: 'ACCOUNT_NOT_VERIFIED',
        params: {
          channel: 'EMAIL',
          verificationId: signUpRes.body.verificationId,
        },
      });
    });

    it('blocks suspended accounts', async () => {
      const { email } = await registerByEmail();
      await prisma.user.update({
        where: { email },
        data: { status: 'SUSPENDED' },
      });
      const res = await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: email, password: PASSWORD })
        .expect(403);
      expect(res.body.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('locks an account after repeated failures (rate limiter)', async () => {
      // A limiter without the test multiplier, on the real Redis.
      const limiter = new RateLimiter(app.get(RedisService), {
        get: () => 1,
      } as never);
      const key = `test-lock:${Date.now()}`;
      for (let i = 0; i < 3; i++)
        expect((await limiter.hit(key, 3, 60)).allowed).toBe(true);
      expect((await limiter.hit(key, 3, 60)).allowed).toBe(false);
      expect((await limiter.isBlocked(key, 3)).allowed).toBe(false);
      await limiter.reset(key);
      expect((await limiter.isBlocked(key, 3)).allowed).toBe(true);
    });
  });

  describe('sessions', () => {
    it('rotates the refresh token and detects reuse of a stolen one', async () => {
      const { cookies } = await registerByEmail();
      const first = await http()
        .post('/api/v1/auth/refresh')
        .set('Cookie', cookies)
        .send({})
        .expect(200);
      expect(first.body.accessToken).toEqual(expect.any(String));
      const rotated = cookiesOf(first);
      expect(rotated.find((c) => c.startsWith('ll_refresh='))).not.toBe(
        cookies.find((c) => c.startsWith('ll_refresh=')),
      );

      // The old token used again after the grace period = theft → session revoked.
      await prisma.authSession.updateMany({
        data: { rotatedAt: new Date(Date.now() - 120_000) },
        where: { revokedAt: null },
      });
      const reuse = await http()
        .post('/api/v1/auth/refresh')
        .set('Cookie', cookies)
        .send({})
        .expect(401);
      expect(reuse.body.code).toBe('SESSION_EXPIRED');
      await http()
        .post('/api/v1/auth/refresh')
        .set('Cookie', rotated)
        .send({})
        .expect(401);
      await http()
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${first.body.accessToken}`)
        .expect(401);
    });

    it('signs out: cookies cleared and the access token stops working at once', async () => {
      const { cookies, auth } = await registerByEmail();
      await http().get('/api/v1/me').set('Authorization', auth).expect(200);
      const out = await http()
        .post('/api/v1/auth/sign-out')
        .set('Cookie', cookies)
        .send({})
        .expect(204);
      expect(
        (out.headers['set-cookie'] as unknown as string[]).join('\n'),
      ).toMatch(/ll_refresh=;/);
      const after = await http()
        .get('/api/v1/me')
        .set('Authorization', auth)
        .expect(401);
      expect(after.body.code).toBe('SESSION_EXPIRED');
    });

    it('supports body tokens for mobile apps', async () => {
      const { email } = await registerByEmail();
      const signIn = await http()
        .post('/api/v1/auth/sign-in')
        .set('x-auth-transport', 'body')
        .send({ identifier: email, password: PASSWORD })
        .expect(200);
      expect(signIn.body.refreshToken).toEqual(expect.any(String));
      const refreshed = await http()
        .post('/api/v1/auth/refresh')
        .set('x-auth-transport', 'body')
        .send({ refreshToken: signIn.body.refreshToken })
        .expect(200);
      expect(refreshed.body.refreshToken).not.toBe(signIn.body.refreshToken);
    });

    it('lists devices and signs out the others', async () => {
      const { email, auth } = await registerByEmail();
      const second = await http()
        .post('/api/v1/auth/sign-in')
        .set('User-Agent', 'Phone browser')
        .send({ identifier: email, password: PASSWORD })
        .expect(200);
      const list = await http()
        .get('/api/v1/me/sessions')
        .set('Authorization', auth)
        .expect(200);
      expect(list.body).toHaveLength(2);
      expect(
        list.body.filter((s: { current: boolean }) => s.current),
      ).toHaveLength(1);

      await http()
        .post('/api/v1/me/sessions/revoke-others')
        .set('Authorization', auth)
        .expect(200);
      await http()
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${second.body.accessToken}`)
        .expect(401);
      await http().get('/api/v1/me').set('Authorization', auth).expect(200);
    });

    it('rejects tampered tokens', async () => {
      const { auth } = await registerByEmail();
      const tampered =
        auth.slice(0, -4) + (auth.endsWith('AAAA') ? 'BBBB' : 'AAAA');
      await http().get('/api/v1/me').set('Authorization', tampered).expect(401);
      await http().get('/api/v1/me').expect(401);
    });
  });

  describe('passwords', () => {
    it('resets with a code (same answer for unknown accounts) and signs out other devices', async () => {
      const { email, auth } = await registerByEmail();
      const unknown = await http()
        .post('/api/v1/auth/password/forgot')
        .send({ identifier: 'ghost@example.com' })
        .expect(202);
      expect(unknown.body).toMatchObject({
        verificationId: expect.any(String),
        channel: 'EMAIL',
      });

      const sent = fakeEmail.sent.length;
      const forgot = await http()
        .post('/api/v1/auth/password/forgot')
        .send({ identifier: email })
        .expect(202);
      expect(fakeEmail.sent.length).toBe(sent + 1);
      const code = codeFrom(fakeEmail.sent.at(-1)?.text);
      expect(fakeEmail.sent.at(-1)?.text).toMatch(/password reset code/);

      // Asking again within the cooldown: still 202 (no enumeration), same code, no new email.
      const again = await http()
        .post('/api/v1/auth/password/forgot')
        .send({ identifier: email })
        .expect(202);
      expect(again.body.verificationId).toBe(forgot.body.verificationId);
      expect(fakeEmail.sent.length).toBe(sent + 1);

      const reset = await http()
        .post('/api/v1/auth/password/reset')
        .send({
          verificationId: forgot.body.verificationId,
          code,
          password: 'New-bole-pass-77',
        })
        .expect(200);
      expect(reset.body.accessToken).toEqual(expect.any(String));
      await http().get('/api/v1/me').set('Authorization', auth).expect(401); // old device signed out
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: email, password: PASSWORD })
        .expect(401);
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: email, password: 'New-bole-pass-77' })
        .expect(200);
    });

    it('changes the password with the current one', async () => {
      const { email, auth } = await registerByEmail();
      const bad = await http()
        .post('/api/v1/me/password')
        .set('Authorization', auth)
        .send({ currentPassword: 'nope', newPassword: 'Another-pass-99' })
        .expect(422);
      expect(bad.body.code).toBe('CURRENT_PASSWORD_INVALID');
      await http()
        .post('/api/v1/me/password')
        .set('Authorization', auth)
        .send({ currentPassword: PASSWORD, newPassword: 'Another-pass-99' })
        .expect(204);
      await http().get('/api/v1/me').set('Authorization', auth).expect(200); // this device stays signed in
      await http()
        .post('/api/v1/auth/sign-in')
        .send({ identifier: email, password: 'Another-pass-99' })
        .expect(200);
    });
  });

  describe('Google', () => {
    it('creates a verified account, then signs the same person in again', async () => {
      const email = uniqueEmail();
      const first = await http()
        .post('/api/v1/auth/google')
        .send({ idToken: `google:sub-${email}:${email}` })
        .expect(200);
      expect(first.body.user).toMatchObject({
        email,
        displayName: 'Google User',
      });
      const again = await http()
        .post('/api/v1/auth/google')
        .send({ idToken: `google:sub-${email}:${email}` })
        .expect(200);
      expect(again.body.user.id).toBe(first.body.user.id);
      const me = await http()
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${first.body.accessToken}`)
        .expect(200);
      expect(me.body).toMatchObject({
        emailVerified: true,
        hasPassword: false,
      });
    });

    it('links to an existing verified account with the same email', async () => {
      const { email, body } = await registerByEmail();
      const google = await http()
        .post('/api/v1/auth/google')
        .send({ idToken: `google:sub-link-${email}:${email}` })
        .expect(200);
      expect(google.body.user.id).toBe(body.user.id);
    });

    it('takes over an unfinished sign-up safely (its password is discarded)', async () => {
      const email = uniqueEmail();
      await http()
        .post('/api/v1/auth/sign-up')
        .send({
          method: 'email',
          email,
          password: PASSWORD,
          displayName: 'Someone',
        })
        .expect(201);
      await http()
        .post('/api/v1/auth/google')
        .send({ idToken: `google:sub-takeover-${email}:${email}` })
        .expect(200);
      const user = await prisma.user.findFirstOrThrow({ where: { email } });
      expect(user.passwordHash).toBeNull();
      expect(user.emailVerifiedAt).not.toBeNull();
    });

    it('refuses unverified Google emails and bad tokens', async () => {
      await http()
        .post('/api/v1/auth/google')
        .send({ idToken: `google:sub-x:${uniqueEmail()}:unverified` })
        .expect(401);
      await http()
        .post('/api/v1/auth/google')
        .send({ idToken: 'not-a-google-token-at-all' })
        .expect(401);
    });
  });

  describe('permissions and language', () => {
    it('allows platform routes only to super admins', async () => {
      const user = await signUp(app, prisma);
      await http()
        .get('/api/v1/auth-probe/platform')
        .set('Authorization', user.auth)
        .expect(403);
      const admin = await signUp(app, prisma, { platformRole: 'SUPER_ADMIN' });
      await http()
        .get('/api/v1/auth-probe/platform')
        .set('Authorization', admin.auth)
        .expect(200);
    });

    it('maps community roles to permissions', async () => {
      const communityId = (
        await prisma.community.create({
          data: { name: 'Bole', slug: `bole-auth-${Date.now()}` },
        })
      ).id;
      const member = await signUp(app, prisma);
      const admin = await signUp(app, prisma);
      await addMember(prisma, communityId, member.id);
      await addMember(prisma, communityId, admin.id, 'ADMIN');
      const outsider = await signUp(app, prisma);
      const blocked = await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/approve`)
        .set('Authorization', outsider.auth)
        .expect(403);
      expect(blocked.body.code).toBe('NOT_COMMUNITY_MEMBER');
      await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/approve`)
        .set('Authorization', member.auth)
        .expect(403);
      await http()
        .get(`/api/v1/auth-probe/communities/${communityId}/approve`)
        .set('Authorization', admin.auth)
        .expect(200);
    });

    it('uses the saved language unless the client chooses one', async () => {
      const user = await signUp(app, prisma);
      await prisma.user.update({
        where: { id: user.id },
        data: { locale: 'am' },
      });
      const saved = await http()
        .get('/api/v1/auth-probe/whoami')
        .set('Authorization', user.auth)
        .expect(200);
      expect(saved.body.locale).toBe('am');
      const chosen = await http()
        .get('/api/v1/auth-probe/whoami')
        .set('Authorization', user.auth)
        .set('Accept-Language', 'en')
        .expect(200);
      expect(chosen.body.locale).toBe('en');
    });
  });
});
