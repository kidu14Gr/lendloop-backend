import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  CommunityRole,
  PlatformRole,
} from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { SessionsService } from '../../src/modules/auth/sessions.service.js';
import { TokenService } from '../../src/modules/auth/token.service.js';

export interface TestAccount {
  id: string;
  email: string;
  /** `Authorization` header value (a real access token for a real session). */
  auth: string;
}

/** Creates a verified account with a signed-in session (test setup shortcut). */
export async function signUp(
  app: NestExpressApplication,
  prisma: PrismaService,
  options: { platformRole?: PlatformRole; displayName?: string } = {},
): Promise<TestAccount> {
  const tag = randomUUID().slice(0, 8);
  const user = await prisma.user.create({
    data: {
      email: `user-${tag}@example.com`,
      emailVerifiedAt: new Date(),
      displayName: options.displayName ?? `Test ${tag}`,
      platformRole: options.platformRole ?? 'USER',
    },
  });
  const session = await app.get(SessionsService).create(user.id, {});
  const access = await app
    .get(TokenService)
    .issue({ userId: user.id, sessionId: session.sessionId });
  return { id: user.id, email: user.email!, auth: `Bearer ${access.token}` };
}

/** Inserts an ACTIVE membership directly (test setup shortcut). */
export async function addMember(
  prisma: PrismaService,
  communityId: string,
  userId: string,
  role: CommunityRole = 'MEMBER',
): Promise<string> {
  const membership = await prisma.membership.create({
    data: { communityId, userId, role, status: 'ACTIVE', joinedAt: new Date() },
  });
  return membership.id;
}
