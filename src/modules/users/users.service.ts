import { Injectable, Logger } from '@nestjs/common';
import {
  type CommunityRole,
  type MembershipStatus,
  type User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  communityPermissionsFor,
  platformPermissionsFor,
} from '../auth/permissions.js';
import type { UpdateMeInput } from './users.schemas.js';

/** Don't write `last_seen_at` more often than this per user. */
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(private readonly prisma: PrismaService) {}

  findById(id: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { id } });
  }

  /**
   * Account deletion: rows are kept (loan history, reviews) but personal data
   * is erased, credentials removed and every session ended.
   */
  async anonymize(userId: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          email: null,
          phone: null,
          firstName: null,
          lastName: null,
          avatarUrl: null,
          bio: null,
          passwordHash: null,
          displayName: 'Deleted user',
          deletedAt: new Date(),
        },
      }),
      this.prisma.authSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.oAuthAccount.deleteMany({ where: { userId } }),
    ]);
  }

  /** Records activity at most every few minutes. Never fails the request. */
  touchLastSeen(user: User): void {
    const now = Date.now();
    if (
      user.lastSeenAt &&
      now - user.lastSeenAt.getTime() < LAST_SEEN_THROTTLE_MS
    )
      return;
    this.prisma.user
      .update({ where: { id: user.id }, data: { lastSeenAt: new Date(now) } })
      .catch((error: unknown) =>
        this.logger.warn('Could not update last_seen_at', {
          userId: user.id,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
  }

  /** The caller's membership in a community, if any. */
  findMembership(
    userId: string,
    communityId: string,
  ): Promise<{ role: CommunityRole; status: MembershipStatus } | null> {
    return this.prisma.membership.findUnique({
      where: { userId_communityId: { userId, communityId } },
      select: { role: true, status: true },
    });
  }

  /** Whether two users are both ACTIVE members of at least one community. */
  async sharesActiveCommunity(userA: string, userB: string): Promise<boolean> {
    const shared = await this.prisma.membership.count({
      where: {
        userId: userA,
        status: 'ACTIVE',
        community: {
          memberships: { some: { userId: userB, status: 'ACTIVE' } },
        },
      },
    });
    return shared > 0;
  }

  updateProfile(userId: string, input: UpdateMeInput): Promise<User> {
    return this.prisma.user.update({ where: { id: userId }, data: input });
  }

  /**
   * The signed-in user's profile with everything the apps need to render
   * navigation: permissions per community and platform-wide.
   */
  async getMe(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        memberships: {
          orderBy: { createdAt: 'asc' },
          include: {
            community: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });

    return {
      id: user.id,
      email: user.email,
      phone: user.phone,
      firstName: user.firstName,
      lastName: user.lastName,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      locale: user.locale,
      emailNotifications: user.emailNotifications,
      emailVerified: user.emailVerifiedAt !== null,
      phoneVerified: user.phoneVerifiedAt !== null,
      hasPassword: user.passwordHash !== null,
      platformRole: user.platformRole,
      createdAt: user.createdAt,
      permissions: platformPermissionsFor(user.platformRole),
      memberships: user.memberships.map((membership) => ({
        community: membership.community,
        role: membership.role,
        status: membership.status,
        permissions: communityPermissionsFor(user.platformRole, membership),
      })),
    };
  }
}
