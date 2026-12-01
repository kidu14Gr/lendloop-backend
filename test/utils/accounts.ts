import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type {
  CommunityRole,
  PlatformRole,
} from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { bearer, fakeClerkUser } from './fake-auth.js';

export interface TestAccount {
  id: string;
  clerkId: string;
  /** `Authorization` header value. */
  auth: string;
}

/** Signs up a fake Clerk user through the API (first request creates the account). */
export async function signUp(
  app: NestExpressApplication,
  prisma: PrismaService,
  options: { platformRole?: PlatformRole; displayName?: string } = {},
): Promise<TestAccount> {
  const profile = fakeClerkUser(
    options.displayName
      ? { firstName: options.displayName, lastName: null }
      : {},
  );
  const auth = bearer(profile.externalId);
  await request(app.getHttpServer())
    .get('/api/v1/me')
    .set('Authorization', auth)
    .expect(200);
  const user = await prisma.user.update({
    where: { clerkId: profile.externalId },
    data: { platformRole: options.platformRole ?? 'USER' },
  });
  return { id: user.id, clerkId: profile.externalId, auth };
}

/** Inserts an ACTIVE membership directly (test setup shortcut). */
export async function addMember(
  prisma: PrismaService,
  communityId: string,
  userId: string,
  role: CommunityRole = 'MEMBER',
): Promise<string> {
  const membership = await prisma.membership.create({
    data: {
      communityId,
      userId,
      role,
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
  });
  return membership.id;
}
