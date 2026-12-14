import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { cursorArgs, toPage } from '../../common/utils/pagination.js';
import {
  Prisma,
  type Report,
  type ReportStatus,
  type ReportTargetType,
  type User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ListingsService } from '../listings/listings.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ShareBoardService } from '../share-board/share-board.service.js';
import type { CreateReportInput, ListReportsQuery } from './reports.schemas.js';

const OPEN_STATUSES: ReportStatus[] = ['OPEN', 'REVIEWING'];
/** Targets whose content a moderator can remove when resolving. */
const REMOVABLE: ReportTargetType[] = [
  'LISTING',
  'SHARE_POST',
  'MESSAGE',
  'REVIEW',
];

interface ResolvedTarget {
  /** Who the report is about (author / owner / the user). */
  authorId: string | null;
  snapshot: Record<string, string | number | null>;
}

const reportInclude = {
  reporter: { select: { id: true, displayName: true, avatarUrl: true } },
  resolvedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.ReportInclude;

type ReportRow = Prisma.ReportGetPayload<{ include: typeof reportInclude }>;

function toView(row: ReportRow, sameTargetOpen?: number) {
  return {
    id: row.id,
    communityId: row.communityId,
    targetType: row.targetType,
    targetId: row.targetId,
    reason: row.reason,
    description: row.description,
    /** The content as it was when reported. */
    snapshot: row.snapshot,
    status: row.status,
    reporter: row.reporter,
    resolvedBy: row.resolvedBy,
    resolution: row.resolution,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    ...(sameTargetOpen !== undefined && {
      openReportsOnTarget: sameTargetOpen,
    }),
  };
}

/**
 * Members report problems (a user, listing, post, message, loan or review);
 * community moderators work through the queue. Each report keeps a snapshot
 * of the content, because content changes and moderators can't open private
 * chats. Resolving closes every open report about the same item.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly listings: ListingsService,
    private readonly shareBoard: ShareBoardService,
  ) {}

  async create(user: User, communityId: string, input: CreateReportInput) {
    const target = await this.resolveTarget(
      communityId,
      user.id,
      input.targetType,
      input.targetId,
    );
    if (target.authorId === user.id) {
      throw new AppException(ErrorCode.CANNOT_REPORT_SELF, HttpStatus.CONFLICT);
    }
    const duplicate = await this.prisma.report.count({
      where: {
        reporterId: user.id,
        targetType: input.targetType,
        targetId: input.targetId,
        status: { in: OPEN_STATUSES },
      },
    });
    if (duplicate)
      throw new AppException(ErrorCode.REPORT_DUPLICATE, HttpStatus.CONFLICT);

    const report = await this.prisma.report.create({
      data: {
        communityId,
        reporterId: user.id,
        targetType: input.targetType,
        targetId: input.targetId,
        reason: input.reason,
        description: input.description ?? null,
        snapshot: { ...target.snapshot, authorId: target.authorId },
      },
      include: reportInclude,
    });

    const moderators = await this.prisma.membership.findMany({
      where: {
        communityId,
        status: 'ACTIVE',
        role: { in: ['MODERATOR', 'ADMIN'] },
      },
      select: { userId: true },
    });
    await this.notifications.notify(
      moderators.map((m) => m.userId),
      'report.created',
      { communityId, reportId: report.id },
      { exclude: user.id },
    );
    // The reporter sees a confirmation without the moderation details.
    return {
      id: report.id,
      status: report.status,
      createdAt: report.createdAt,
    };
  }

  /** The moderation queue (open + reviewing by default). */
  async list(communityId: string, query: ListReportsQuery) {
    const rows = await this.prisma.report.findMany({
      where: {
        communityId,
        status: query.status ?? { in: OPEN_STATUSES },
        ...(query.targetType && { targetType: query.targetType }),
      },
      include: reportInclude,
      orderBy: {
        id:
          query.status && !OPEN_STATUSES.includes(query.status)
            ? 'desc'
            : 'asc',
      },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    const counts = await this.prisma.report.groupBy({
      by: ['targetType', 'targetId'],
      where: {
        communityId,
        status: { in: OPEN_STATUSES },
        targetId: { in: page.items.map((r) => r.targetId) },
      },
      _count: true,
    });
    const countOf = (r: Report) =>
      counts.find(
        (c) => c.targetType === r.targetType && c.targetId === r.targetId,
      )?._count ?? 0;
    return { ...page, items: page.items.map((r) => toView(r, countOf(r))) };
  }

  async get(communityId: string, id: string) {
    const row = await this.prisma.report.findFirst({
      where: { id, communityId },
      include: reportInclude,
    });
    if (!row) throw this.notFound();
    return toView(row);
  }

  /** A moderator takes the report (others see it's being handled). */
  async startReview(actor: User, communityId: string, id: string) {
    await this.assertNotAboutActor(actor, communityId, id);
    await this.transition(communityId, id, 'review', ['OPEN'], {
      status: 'REVIEWING',
    });
    return this.get(communityId, id);
  }

  /**
   * Closes the report — and every other open report about the same item —
   * optionally removing the reported content first.
   */
  async close(
    actor: User,
    communityId: string,
    id: string,
    outcome: 'RESOLVED' | 'DISMISSED',
    input: { resolution?: string; removeContent?: boolean },
  ) {
    const report = await this.prisma.report.findFirst({
      where: { id, communityId },
    });
    if (!report) throw this.notFound();
    this.assertNotAbout(actor, report);
    if (!OPEN_STATUSES.includes(report.status)) {
      throw this.invalid(
        outcome === 'RESOLVED' ? 'resolve' : 'dismiss',
        report.status,
      );
    }
    if (input.removeContent) {
      if (outcome !== 'RESOLVED' || !REMOVABLE.includes(report.targetType)) {
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          HttpStatus.BAD_REQUEST,
          {
            message: 'Request validation failed',
            details: [
              {
                field: 'removeContent',
                message: `Not possible for ${report.targetType} reports`,
              },
            ],
          },
        );
      }
      // Removal goes first: if it's refused (e.g. active loans), the report stays open.
      await this.removeContent(actor, report);
    }

    const now = new Date();
    const related = await this.prisma.report.findMany({
      where: {
        communityId,
        targetType: report.targetType,
        targetId: report.targetId,
        status: { in: OPEN_STATUSES },
      },
      select: { id: true, reporterId: true },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.report.updateMany({
        where: {
          id: { in: related.map((r) => r.id) },
          status: { in: OPEN_STATUSES },
        },
        data: {
          status: outcome,
          resolution: input.resolution ?? null,
          resolvedById: actor.id,
          resolvedAt: now,
        },
      });
      await this.audit.record(
        {
          action:
            outcome === 'RESOLVED' ? 'report.resolved' : 'report.dismissed',
          entityType: 'report',
          entityId: id,
          communityId,
          metadata: {
            targetType: report.targetType,
            targetId: report.targetId,
            closedReports: related.length,
            contentRemoved: Boolean(input.removeContent),
          },
        },
        tx,
      );
    });

    await this.notifications.notify(
      related.map((r) => r.reporterId),
      'report.resolved',
      { communityId, reportId: id },
    );
    return this.get(communityId, id);
  }

  // ── Helpers ────────────────────────────────────────────────────

  /** Another moderator has to decide reports about your own content. */
  private assertNotAbout(actor: User, report: Report): void {
    const snapshot = report.snapshot as { authorId?: string } | null;
    if (snapshot?.authorId === actor.id) {
      throw new AppException(ErrorCode.REPORT_ABOUT_YOU, HttpStatus.FORBIDDEN, {
        message: "You can't handle a report about your own content",
      });
    }
  }

  private async assertNotAboutActor(
    actor: User,
    communityId: string,
    id: string,
  ): Promise<void> {
    const report = await this.prisma.report.findFirst({
      where: { id, communityId },
    });
    if (!report) throw this.notFound();
    this.assertNotAbout(actor, report);
  }

  private async transition(
    communityId: string,
    id: string,
    action: string,
    from: ReportStatus[],
    data: Prisma.ReportUpdateManyMutationInput,
  ): Promise<void> {
    const { count } = await this.prisma.report.updateMany({
      where: { id, communityId, status: { in: from } },
      data,
    });
    if (!count) {
      const report = await this.prisma.report.findFirst({
        where: { id, communityId },
      });
      if (!report) throw this.notFound();
      throw this.invalid(action, report.status);
    }
  }

  private async removeContent(actor: User, report: Report): Promise<void> {
    const moderator = { userId: actor.id, canModerate: true };
    switch (report.targetType) {
      case 'LISTING':
        return this.listings.remove(
          moderator,
          report.communityId,
          report.targetId,
        );
      case 'SHARE_POST':
        return this.shareBoard.remove(
          moderator,
          report.communityId,
          report.targetId,
        );
      case 'MESSAGE':
      case 'REVIEW':
        await this.prisma.$transaction(async (tx) => {
          if (report.targetType === 'MESSAGE') {
            await tx.message.updateMany({
              where: { id: report.targetId, deletedAt: null },
              data: { deletedAt: new Date() },
            });
          } else {
            await tx.review.deleteMany({ where: { id: report.targetId } });
          }
          await this.audit.record(
            {
              action:
                report.targetType === 'MESSAGE'
                  ? 'message.removed'
                  : 'review.removed',
              entityType: report.targetType.toLowerCase(),
              entityId: report.targetId,
              communityId: report.communityId,
              metadata: { reportId: report.id },
            },
            tx,
          );
        });
        return;
      default:
        return;
    }
  }

  /**
   * Checks the target exists in this community and that the reporter could
   * see it; returns who it's about and a snapshot of its content.
   */
  private async resolveTarget(
    communityId: string,
    reporterId: string,
    type: ReportTargetType,
    id: string,
  ): Promise<ResolvedTarget> {
    const found = await this.findTarget(communityId, reporterId, type, id);
    if (!found)
      throw new AppException(
        ErrorCode.REPORT_TARGET_NOT_FOUND,
        HttpStatus.NOT_FOUND,
      );
    return found;
  }

  private async findTarget(
    communityId: string,
    reporterId: string,
    type: ReportTargetType,
    id: string,
  ): Promise<ResolvedTarget | null> {
    switch (type) {
      case 'USER': {
        const membership = await this.prisma.membership.findFirst({
          where: { userId: id, communityId },
          include: { user: { select: { displayName: true } } },
        });
        return membership
          ? {
              authorId: id,
              snapshot: { displayName: membership.user.displayName },
            }
          : null;
      }
      case 'LISTING': {
        const listing = await this.prisma.listing.findFirst({
          where: { id, communityId, deletedAt: null },
        });
        return listing
          ? {
              authorId: listing.ownerId,
              snapshot: {
                title: listing.title,
                description: listing.description,
              },
            }
          : null;
      }
      case 'SHARE_POST': {
        const post = await this.prisma.sharePost.findFirst({
          where: { id, communityId, deletedAt: null },
        });
        return post
          ? {
              authorId: post.authorId,
              snapshot: { title: post.title, body: post.body, type: post.type },
            }
          : null;
      }
      case 'MESSAGE': {
        // Only a participant can report a message (they're the only ones who saw it).
        const message = await this.prisma.message.findFirst({
          where: {
            id,
            deletedAt: null,
            conversation: {
              communityId,
              participants: { some: { userId: reporterId } },
            },
          },
        });
        return message
          ? {
              authorId: message.senderId,
              snapshot: {
                body: message.body,
                conversationId: message.conversationId,
              },
            }
          : null;
      }
      case 'LOAN': {
        const loan = await this.prisma.loan.findFirst({
          where: {
            id,
            communityId,
            OR: [{ borrowerId: reporterId }, { lenderId: reporterId }],
          },
          include: { listing: { select: { title: true } } },
        });
        if (!loan) return null;
        return {
          authorId:
            loan.borrowerId === reporterId ? loan.lenderId : loan.borrowerId,
          snapshot: { listingTitle: loan.listing.title, status: loan.status },
        };
      }
      case 'REVIEW': {
        const review = await this.prisma.review.findFirst({
          where: { id, loan: { communityId } },
        });
        return review
          ? {
              authorId: review.reviewerId,
              snapshot: { rating: review.rating, comment: review.comment },
            }
          : null;
      }
    }
  }

  private invalid(action: string, status: ReportStatus): AppException {
    return new AppException(
      ErrorCode.REPORT_INVALID_TRANSITION,
      HttpStatus.CONFLICT,
      {
        params: { action, status },
      },
    );
  }

  private notFound(): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message: 'Report not found',
    });
  }
}
