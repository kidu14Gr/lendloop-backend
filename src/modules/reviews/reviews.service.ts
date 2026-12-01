import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  cursorArgs,
  type PaginationQuery,
  toPage,
} from '../../common/utils/pagination.js';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { LoansService } from '../loans/loans.service.js';
import { UsersService } from '../users/users.service.js';

/** Reviews can be written for this long after the item came back. */
const REVIEW_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * After a loan is RETURNED, borrower and lender rate each other (1–5 stars,
 * optional comment), once each. Ratings build trust between neighbors.
 */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly loans: LoansService,
    private readonly users: UsersService,
  ) {}

  async create(
    user: User,
    loanId: string,
    input: { rating: number; comment?: string },
  ) {
    const { loan, role } = await this.loans.access(user, loanId);
    if (role === 'moderator') throw this.notAllowed('not_participant');
    if (loan.status !== 'RETURNED' || !loan.returnedAt)
      throw this.notAllowed('not_returned');
    if (Date.now() - loan.returnedAt.getTime() > REVIEW_WINDOW_MS) {
      throw this.notAllowed('window_closed');
    }

    try {
      const review = await this.prisma.review.create({
        data: {
          loanId,
          reviewerId: user.id,
          revieweeId: role === 'borrower' ? loan.lenderId : loan.borrowerId,
          rating: input.rating,
          comment: input.comment ?? null,
        },
      });
      return {
        id: review.id,
        loanId,
        revieweeId: review.revieweeId,
        rating: review.rating,
        comment: review.comment,
        createdAt: review.createdAt,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppException(
          ErrorCode.REVIEW_ALREADY_EXISTS,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }
  }

  /**
   * A neighbor's reviews and average rating. Visible to people who share an
   * active community with them (and to themselves / platform admins).
   */
  async forUser(viewer: User, userId: string, query: PaginationQuery) {
    const allowed =
      viewer.id === userId ||
      viewer.platformRole === 'SUPER_ADMIN' ||
      (await this.users.sharesActiveCommunity(viewer.id, userId));
    if (!allowed) {
      throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
        message: 'User not found',
      });
    }

    const [stats, rows] = await Promise.all([
      this.prisma.review.aggregate({
        where: { revieweeId: userId },
        _avg: { rating: true },
        _count: true,
      }),
      this.prisma.review.findMany({
        where: { revieweeId: userId },
        orderBy: { id: 'desc' },
        include: {
          reviewer: {
            select: { id: true, displayName: true, avatarUrl: true },
          },
          loan: { select: { lenderId: true } },
        },
        ...cursorArgs(query),
      }),
    ]);
    const page = toPage(rows, query.limit);
    return {
      summary: {
        averageRating:
          stats._avg.rating === null
            ? null
            : Math.round(stats._avg.rating * 10) / 10,
        count: stats._count,
      },
      nextCursor: page.nextCursor,
      items: page.items.map((r) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
        reviewer: r.reviewer,
        /** Whether this review is about them as the lender or the borrower. */
        as: r.loan.lenderId === userId ? 'lender' : 'borrower',
      })),
    };
  }

  private notAllowed(reason: string): AppException {
    return new AppException(ErrorCode.REVIEW_NOT_ALLOWED, HttpStatus.CONFLICT, {
      params: { reason },
    });
  }
}
