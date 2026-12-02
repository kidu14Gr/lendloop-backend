import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { cursorArgs, toPage } from '../../common/utils/pagination.js';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { localize } from '../catalog/localize.js';
import type {
  AuditLogQuery,
  ListUsersQuery,
  UpdateUserInput,
} from './admin.schemas.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Data behind the admin dashboards: platform-wide for super admins, and
 * per community for community admins (`communityId` set).
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ── Users (platform) ───────────────────────────────────────────

  async listUsers(query: ListUsersQuery) {
    const rows = await this.prisma.user.findMany({
      where: {
        ...(query.status && { status: query.status }),
        ...(query.platformRole && { platformRole: query.platformRole }),
        ...(query.includeDeleted ? {} : { deletedAt: null }),
        ...(query.q && {
          OR: [
            { displayName: { contains: query.q, mode: 'insensitive' } },
            { email: { contains: query.q, mode: 'insensitive' } },
            { phone: { contains: query.q } },
          ],
        }),
      },
      include: { _count: { select: { memberships: true } } },
      orderBy: { id: 'desc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return {
      ...page,
      items: page.items.map((u) => ({
        id: u.id,
        displayName: u.displayName,
        email: u.email,
        phone: u.phone,
        avatarUrl: u.avatarUrl,
        platformRole: u.platformRole,
        status: u.status,
        deleted: u.deletedAt !== null,
        communities: u._count.memberships,
        lastSeenAt: u.lastSeenAt,
        createdAt: u.createdAt,
      })),
    };
  }

  async getUser(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: {
        memberships: {
          include: {
            community: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });
    if (!user) throw this.notFound('User not found');

    const [borrowed, lent, listings, reportsAgainst, rating] =
      await Promise.all([
        this.prisma.loan.count({ where: { borrowerId: id } }),
        this.prisma.loan.count({ where: { lenderId: id } }),
        this.prisma.listing.count({ where: { ownerId: id, deletedAt: null } }),
        this.prisma.report.count({
          where: {
            OR: [
              { targetType: 'USER', targetId: id },
              { snapshot: { path: ['authorId'], equals: id } },
            ],
          },
        }),
        this.prisma.review.aggregate({
          where: { revieweeId: id },
          _avg: { rating: true },
          _count: true,
        }),
      ]);

    return {
      id: user.id,
      emailVerified: user.emailVerifiedAt !== null,
      phoneVerified: user.phoneVerifiedAt !== null,
      displayName: user.displayName,
      email: user.email,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      locale: user.locale,
      platformRole: user.platformRole,
      status: user.status,
      deletedAt: user.deletedAt,
      lastSeenAt: user.lastSeenAt,
      createdAt: user.createdAt,
      memberships: user.memberships.map((m) => ({
        community: m.community,
        role: m.role,
        status: m.status,
        joinedAt: m.joinedAt,
      })),
      stats: {
        loansAsBorrower: borrowed,
        loansAsLender: lent,
        activeListings: listings,
        reportsAgainst,
        averageRating:
          rating._avg.rating === null
            ? null
            : Math.round(rating._avg.rating * 10) / 10,
        reviewCount: rating._count,
      },
    };
  }

  /**
   * Suspend/ban/reactivate an account or change its platform role. A
   * suspended or banned user is refused by the API immediately (AuthGuard).
   */
  async updateUser(actor: User, id: string, input: UpdateUserInput) {
    if (actor.id === id) {
      throw new AppException(
        ErrorCode.CANNOT_TARGET_SELF,
        HttpStatus.CONFLICT,
        {
          message: 'Ask another platform admin to change your account',
        },
      );
    }
    await this.prisma.$transaction(async (tx) => {
      // Serialize changes to super admins so the last one can't be removed concurrently.
      await tx.$queryRaw`SELECT 1 FROM "users" WHERE "platform_role" = 'SUPER_ADMIN' FOR UPDATE`;
      const user = await tx.user.findUnique({ where: { id } });
      if (!user) throw this.notFound('User not found');

      const losesAdmin =
        user.platformRole === 'SUPER_ADMIN' &&
        user.status === 'ACTIVE' &&
        (input.platformRole === 'USER' ||
          (input.status !== undefined && input.status !== 'ACTIVE'));
      if (losesAdmin) {
        const others = await tx.user.count({
          where: {
            platformRole: 'SUPER_ADMIN',
            status: 'ACTIVE',
            deletedAt: null,
            id: { not: id },
          },
        });
        if (!others)
          throw new AppException(
            ErrorCode.LAST_SUPER_ADMIN,
            HttpStatus.CONFLICT,
          );
      }

      await tx.user.update({
        where: { id },
        data: { status: input.status, platformRole: input.platformRole },
      });
      await this.audit.record(
        {
          action: 'user.updated',
          entityType: 'user',
          entityId: id,
          metadata: {
            from: { status: user.status, platformRole: user.platformRole },
            to: {
              status: input.status ?? user.status,
              platformRole: input.platformRole ?? user.platformRole,
            },
            reason: input.reason,
          },
        },
        tx,
      );
    });
    return this.getUser(id);
  }

  // ── Communities overview (platform) ────────────────────────────

  async communitiesOverview() {
    const communities = await this.prisma.community.findMany({
      orderBy: { createdAt: 'asc' },
    });
    const ids = communities.map((c) => c.id);
    const [members, pending, listings, openLoans, openReports] =
      await Promise.all([
        this.countBy('membership', {
          communityId: { in: ids },
          status: 'ACTIVE',
        }),
        this.countBy('membership', {
          communityId: { in: ids },
          status: 'PENDING',
        }),
        this.countBy('listing', {
          communityId: { in: ids },
          status: 'ACTIVE',
          deletedAt: null,
        }),
        this.countBy('loan', {
          communityId: { in: ids },
          status: {
            in: ['REQUESTED', 'APPROVED', 'PICKED_UP', 'OVERDUE', 'DISPUTED'],
          },
        }),
        this.countBy('report', {
          communityId: { in: ids },
          status: { in: ['OPEN', 'REVIEWING'] },
        }),
      ]);
    return communities.map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      city: c.city,
      isActive: c.isActive,
      createdAt: c.createdAt,
      stats: {
        members: members.get(c.id) ?? 0,
        pendingApplications: pending.get(c.id) ?? 0,
        activeListings: listings.get(c.id) ?? 0,
        openLoans: openLoans.get(c.id) ?? 0,
        openReports: openReports.get(c.id) ?? 0,
      },
    }));
  }

  // ── Stats (platform, or one community) ─────────────────────────

  async stats(communityId?: string) {
    const now = Date.now();
    const scope = communityId ? { communityId } : {};
    const [
      users,
      activeUsers30d,
      newUsers7d,
      members,
      pendingApplications,
      activeListings,
      loansByStatus,
      newLoans30d,
      openSharePosts,
      openReports,
      topCategories,
      loansPerDay,
    ] = await Promise.all([
      communityId
        ? Promise.resolve(null)
        : this.prisma.user.count({ where: { deletedAt: null } }),
      communityId
        ? this.prisma.membership.count({
            where: {
              communityId,
              status: 'ACTIVE',
              user: { lastSeenAt: { gte: new Date(now - 30 * DAY_MS) } },
            },
          })
        : this.prisma.user.count({
            where: {
              deletedAt: null,
              lastSeenAt: { gte: new Date(now - 30 * DAY_MS) },
            },
          }),
      communityId
        ? this.prisma.membership.count({
            where: {
              communityId,
              status: 'ACTIVE',
              joinedAt: { gte: new Date(now - 7 * DAY_MS) },
            },
          })
        : this.prisma.user.count({
            where: {
              deletedAt: null,
              createdAt: { gte: new Date(now - 7 * DAY_MS) },
            },
          }),
      this.prisma.membership.count({ where: { ...scope, status: 'ACTIVE' } }),
      this.prisma.membership.count({ where: { ...scope, status: 'PENDING' } }),
      this.prisma.listing.count({
        where: { ...scope, status: 'ACTIVE', deletedAt: null },
      }),
      this.prisma.loan.groupBy({ by: ['status'], where: scope, _count: true }),
      this.prisma.loan.count({
        where: { ...scope, createdAt: { gte: new Date(now - 30 * DAY_MS) } },
      }),
      this.prisma.sharePost.count({
        where: {
          ...scope,
          status: 'OPEN',
          deletedAt: null,
          expiresAt: { gt: new Date(now) },
        },
      }),
      this.prisma.report.count({
        where: { ...scope, status: { in: ['OPEN', 'REVIEWING'] } },
      }),
      this.topCategories(communityId),
      this.loansPerDay(communityId),
    ]);

    return {
      ...(users !== null && { users }),
      activeUsers30d,
      newMembers7d: newUsers7d,
      members,
      pendingApplications,
      activeListings,
      loans: {
        byStatus: Object.fromEntries(
          loansByStatus.map((g) => [g.status, g._count]),
        ),
        last30Days: newLoans30d,
        perDay: loansPerDay,
      },
      openSharePosts,
      openReports,
      topCategories,
    };
  }

  // ── Audit log ──────────────────────────────────────────────────

  async auditLogs(query: AuditLogQuery, communityId?: string) {
    const rows = await this.prisma.auditLog.findMany({
      where: {
        ...(communityId
          ? { communityId }
          : query.communityId && { communityId: query.communityId }),
        ...(query.actorId && { actorId: query.actorId }),
        ...(query.entityType && { entityType: query.entityType }),
        ...(query.entityId && { entityId: query.entityId }),
        ...(query.action && { action: { startsWith: query.action } }),
        ...((query.from || query.to) && {
          createdAt: {
            ...(query.from && { gte: new Date(query.from) }),
            ...(query.to && { lt: new Date(query.to) }),
          },
        }),
      },
      include: { actor: { select: { id: true, displayName: true } } },
      orderBy: { id: 'desc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return {
      ...page,
      items: page.items.map((a) => ({
        id: a.id,
        action: a.action,
        entityType: a.entityType,
        entityId: a.entityId,
        communityId: a.communityId,
        actor: a.actor,
        metadata: a.metadata,
        requestId: a.requestId,
        ipAddress: a.ipAddress,
        createdAt: a.createdAt,
      })),
    };
  }

  // ── Helpers ────────────────────────────────────────────────────

  private async countBy(
    model: 'membership' | 'listing' | 'loan' | 'report',
    where: Record<string, unknown>,
  ): Promise<Map<string, number>> {
    // Each delegate has the same groupBy shape for { by: ['communityId'] }.
    const delegate = this.prisma[model] as unknown as {
      groupBy: (
        args: object,
      ) => Promise<{ communityId: string; _count: number }[]>;
    };
    const rows = await delegate.groupBy({
      by: ['communityId'],
      where,
      _count: true,
    });
    return new Map(rows.map((r) => [r.communityId, r._count]));
  }

  /** Categories with the most active listings, names in the request language. */
  private async topCategories(communityId?: string) {
    const groups = await this.prisma.listing.groupBy({
      by: ['categoryId'],
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        ...(communityId && { communityId }),
      },
      _count: true,
      orderBy: { _count: { categoryId: 'desc' } },
      take: 5,
    });
    const categories = await this.prisma.category.findMany({
      where: { id: { in: groups.map((g) => g.categoryId) } },
      select: { id: true, slug: true, translations: true },
    });
    return groups.map((g) => {
      const category = categories.find((c) => c.id === g.categoryId);
      return {
        categoryId: g.categoryId,
        name: category
          ? localize(category.translations, category.slug).name
          : null,
        listings: g._count,
      };
    });
  }

  /** New loan requests per day over the last 30 days (UTC days, gaps filled with 0). */
  private async loansPerDay(communityId?: string) {
    const since = new Date(Date.now() - 29 * DAY_MS);
    since.setUTCHours(0, 0, 0, 0);
    const rows = await this.prisma.$queryRaw<{ day: Date; count: bigint }[]>`
      SELECT date_trunc('day', "created_at" AT TIME ZONE 'UTC') AS day, count(*) AS count
      FROM "loans"
      WHERE "created_at" >= ${since}
        ${communityId ? Prisma.sql`AND "community_id" = ${communityId}::uuid` : Prisma.empty}
      GROUP BY 1`;
    const byDay = new Map(
      rows.map((r) => [
        new Date(r.day).toISOString().slice(0, 10),
        Number(r.count),
      ]),
    );
    return Array.from({ length: 30 }, (_, i) => {
      const day = new Date(since.getTime() + i * DAY_MS)
        .toISOString()
        .slice(0, 10);
      return { day, count: byDay.get(day) ?? 0 };
    });
  }

  private notFound(message: string): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message,
    });
  }
}
