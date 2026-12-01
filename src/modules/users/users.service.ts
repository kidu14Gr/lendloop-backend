import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  type CommunityRole,
  type MembershipStatus,
  Prisma,
  type User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { defaultDisplayName } from '../auth/identity/clerk-user.mapper.js';
import type { IdentityProfile } from '../auth/identity/identity.types.js';
import {
  communityPermissionsFor,
  platformPermissionsFor,
} from '../auth/permissions.js';
import type { UpdateMeInput } from './users.schemas.js';

/** Don't write `last_seen_at` more often than this per user. */
const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(private readonly prisma: PrismaService) {}

  findByClerkId(clerkId: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { clerkId } });
  }

  /**
   * Creates or updates the local account from the identity provider's
   * profile. Safe to call repeatedly and concurrently (webhooks are retried
   * and can arrive out of order; the first API request may race the
   * `user.created` webhook):
   * - events older than the last synced profile are ignored;
   * - deleted accounts are never resurrected;
   * - the user's own display name, bio and locale are never overwritten.
   */
  async syncIdentity(profile: IdentityProfile): Promise<User> {
    if (!profile.email && !profile.phone) {
      throw new AppException(
        ErrorCode.CONTACT_REQUIRED,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { message: 'The account needs an email address or a phone number' },
      );
    }

    const data = {
      email: profile.email,
      phone: profile.phone,
      firstName: profile.firstName,
      lastName: profile.lastName,
      avatarUrl: profile.avatarUrl,
      identitySyncedAt: profile.updatedAt,
    };

    let step: 'update' | 'create' = 'update';
    try {
      const { count } = await this.prisma.user.updateMany({
        where: {
          clerkId: profile.externalId,
          deletedAt: null,
          OR: [
            { identitySyncedAt: null },
            { identitySyncedAt: { lt: profile.updatedAt } },
          ],
        },
        data,
      });
      if (count > 0) {
        return await this.prisma.user.findUniqueOrThrow({
          where: { clerkId: profile.externalId },
        });
      }

      // Nothing updated: either the account doesn't exist yet, or this
      // profile is stale / the account is deleted (keep it as is).
      const existing = await this.findByClerkId(profile.externalId);
      if (existing) return existing;

      step = 'create';
      return await this.prisma.user.create({
        data: {
          clerkId: profile.externalId,
          displayName: defaultDisplayName(profile),
          ...data,
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;

      // Lost a creation race against a concurrent request: use the winner's row.
      if (step === 'create') {
        const winner = await this.findByClerkId(profile.externalId);
        if (winner) return winner;
      }

      // Otherwise the email/phone belongs to a different account.
      this.logger.warn(
        'Identity conflict: email or phone owned by another account',
        { clerkId: profile.externalId, step },
      );
      throw new AppException(ErrorCode.IDENTITY_CONFLICT, HttpStatus.CONFLICT, {
        message: 'This email or phone number belongs to another account',
      });
    }
  }

  /**
   * The account was deleted in Clerk. Rows are kept (loan history, reviews)
   * but personal data is erased and the account can no longer sign in.
   */
  async anonymizeByClerkId(clerkId: string): Promise<void> {
    await this.prisma.user.updateMany({
      where: { clerkId, deletedAt: null },
      data: {
        email: null,
        phone: null,
        firstName: null,
        lastName: null,
        avatarUrl: null,
        bio: null,
        displayName: 'Deleted user',
        deletedAt: new Date(),
      },
    });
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
