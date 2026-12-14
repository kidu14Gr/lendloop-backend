import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { toPricingView } from '../../common/utils/money.js';
import {
  cursorArgs,
  type PaginationQuery,
  toPage,
} from '../../common/utils/pagination.js';
import {
  type Listing,
  type Loan,
  type LoanStatus,
  Prisma,
  type User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { ObjectStorage } from '../../infra/storage/object-storage.js';
import { AuditService } from '../audit/audit.service.js';
import { hasCommunityPermission, Permission } from '../auth/permissions.js';
import type { NotificationTypeKey } from '../notifications/notification-types.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { UsersService } from '../users/users.service.js';
import { MAX_TOTAL_MINOR, quoteLoan } from './loan-pricing.js';
import {
  allowedLoanActions,
  type LoanAction,
  type LoanRole,
  nextLoanStatus,
  OCCUPYING_STATUSES,
} from './loan-rules.js';
import {
  type ListMyLoansQuery,
  MAX_LOAN_DAYS,
  type RequestExtensionInput,
  type RequestLoanInput,
} from './loans.schemas.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A returned loan can be disputed for this long. */
const DISPUTE_WINDOW_MS = 7 * DAY_MS;

const OPEN: LoanStatus[] = [
  'REQUESTED',
  'APPROVED',
  'PICKED_UP',
  'OVERDUE',
  'DISPUTED',
];
const CLOSED: LoanStatus[] = ['REJECTED', 'CANCELLED', 'RETURNED'];
/** While the item is (or is about to be) with the borrower, the due date can move. */
const EXTENDABLE: LoanStatus[] = ['APPROVED', 'PICKED_UP', 'OVERDUE'];
/** When the parties need each other's phone number to arrange pickup/return. */
const CONTACT_VISIBLE: LoanStatus[] = [
  'APPROVED',
  'PICKED_UP',
  'OVERDUE',
  'DISPUTED',
];

const person = {
  select: { id: true, displayName: true, avatarUrl: true, phone: true },
} as const;

const summaryInclude = {
  listing: {
    select: {
      id: true,
      title: true,
      photos: {
        orderBy: { sortOrder: 'asc' },
        take: 1,
        select: { storageKey: true },
      },
    },
  },
  borrower: person,
  lender: person,
  payments: { select: { status: true, amountMinor: true } },
} satisfies Prisma.LoanInclude;

const detailInclude = {
  ...summaryInclude,
  events: {
    orderBy: { createdAt: 'asc' },
    include: { actor: { select: { id: true, displayName: true } } },
  },
  reviews: {
    select: {
      id: true,
      reviewerId: true,
      rating: true,
      comment: true,
      createdAt: true,
    },
  },
} satisfies Prisma.LoanInclude;

type LoanSummaryRow = Prisma.LoanGetPayload<{ include: typeof summaryInclude }>;
type LoanDetailRow = Prisma.LoanGetPayload<{ include: typeof detailInclude }>;

/** The viewer's relation to a loan. */
export interface LoanAccess {
  loan: Loan;
  role: Exclude<LoanRole, 'system'>;
}

export function amountPaid(
  payments: { status: string; amountMinor: number }[],
): number {
  return payments
    .filter((p) => p.status === 'PAID')
    .reduce((sum, p) => sum + p.amountMinor, 0);
}

@Injectable()
export class LoansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: ObjectStorage,
    private readonly users: UsersService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ── Borrower: request ──────────────────────────────────────────

  async request(
    user: User,
    communityId: string,
    listingId: string,
    input: RequestLoanInput,
  ) {
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);

    const loan = await this.prisma.$transaction(async (tx) => {
      const listing = await tx.listing.findFirst({
        where: { id: listingId, communityId, deletedAt: null },
      });
      if (!listing) throw this.notFound('Listing not found');
      if (listing.status !== 'ACTIVE') {
        throw new AppException(
          ErrorCode.LISTING_NOT_AVAILABLE,
          HttpStatus.CONFLICT,
          {
            params: { status: listing.status },
          },
        );
      }
      if (listing.ownerId === user.id) {
        throw new AppException(ErrorCode.LOAN_OWN_LISTING, HttpStatus.CONFLICT);
      }
      if (input.quantity > listing.quantity) {
        throw this.validation('quantity', `At most ${listing.quantity}`);
      }

      const duplicate = await tx.loan.count({
        where: {
          listingId,
          borrowerId: user.id,
          status: { in: ['REQUESTED', ...OCCUPYING_STATUSES] },
          startsAt: { lt: endsAt },
          endsAt: { gt: startsAt },
        },
      });
      if (duplicate) {
        throw new AppException(
          ErrorCode.LOAN_DUPLICATE_REQUEST,
          HttpStatus.CONFLICT,
        );
      }

      // Fail fast; the binding check happens again when the owner approves.
      await this.assertCapacity(tx, listing, startsAt, endsAt, input.quantity);

      const quote = quoteLoan({
        ...listing,
        quantity: input.quantity,
        startsAt,
        endsAt,
      });
      if (quote.totalMinor > MAX_TOTAL_MINOR) {
        throw this.validation(
          'endsAt',
          'The total is too large; shorten the loan',
        );
      }

      const created = await tx.loan.create({
        data: {
          communityId,
          listingId,
          borrowerId: user.id,
          lenderId: listing.ownerId,
          quantity: input.quantity,
          startsAt,
          endsAt,
          borrowerMessage: input.message ?? null,
          // Price snapshot: later listing edits never change this loan.
          pricingType: listing.pricingType,
          priceMinor: listing.priceMinor,
          currency: listing.currency,
          pricingPeriod: listing.pricingPeriod,
          depositMinor: quote.depositMinor,
          totalMinor: quote.totalMinor,
        },
      });
      await tx.loanEvent.create({
        data: {
          loanId: created.id,
          fromStatus: null,
          toStatus: 'REQUESTED',
          actorId: user.id,
        },
      });
      return created;
    });
    await this.notifyLoan(loan.id, 'loan.requested', [loan.lenderId], user);
    return this.get(user, loan.id);
  }

  /** Booked and blocked windows, for the calendar on the listing page. */
  async availability(
    communityId: string,
    listingId: string,
    from?: string,
    to?: string,
  ) {
    const listing = await this.prisma.listing.findFirst({
      where: { id: listingId, communityId, deletedAt: null },
      select: { id: true, quantity: true },
    });
    if (!listing) throw this.notFound('Listing not found');

    const start = from ? new Date(from) : new Date();
    const end = to ? new Date(to) : new Date(start.getTime() + 60 * DAY_MS);
    if (end <= start || end.getTime() - start.getTime() > 180 * DAY_MS) {
      throw this.validation(
        'to',
        'Must be after `from` and at most 180 days later',
      );
    }

    const [blocked, booked] = await Promise.all([
      this.prisma.listingBlockedPeriod.findMany({
        where: { listingId, startsAt: { lt: end }, endsAt: { gt: start } },
        orderBy: { startsAt: 'asc' },
        select: { startsAt: true, endsAt: true },
      }),
      this.prisma.loan.findMany({
        where: { listingId, ...this.occupyingOverlap(start, end) },
        orderBy: { startsAt: 'asc' },
        select: { startsAt: true, endsAt: true, quantity: true, status: true },
      }),
    ]);
    return {
      quantity: listing.quantity,
      blocked,
      booked: booked.map((b) => ({
        startsAt: b.startsAt,
        // An overdue item is out until it comes back.
        endsAt: b.status === 'OVERDUE' ? null : b.endsAt,
        quantity: b.quantity,
      })),
    };
  }

  // ── Reading ────────────────────────────────────────────────────

  async listMine(user: User, query: ListMyLoansQuery) {
    const where: Prisma.LoanWhereInput = {
      ...(query.role === 'borrower'
        ? { borrowerId: user.id }
        : query.role === 'lender'
          ? { lenderId: user.id }
          : { OR: [{ borrowerId: user.id }, { lenderId: user.id }] }),
      ...(query.communityId && { communityId: query.communityId }),
      ...(query.status
        ? { status: query.status }
        : query.state && {
            status: { in: query.state === 'open' ? OPEN : CLOSED },
          }),
    };
    const rows = await this.prisma.loan.findMany({
      where,
      include: summaryInclude,
      orderBy: { id: 'desc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return {
      ...page,
      items: await Promise.all(
        page.items.map((row) =>
          this.toSummary(
            row,
            row.borrowerId === user.id ? 'borrower' : 'lender',
          ),
        ),
      ),
    };
  }

  /** Moderators: loans of a community, e.g. `status=DISPUTED`. */
  async listForCommunity(
    communityId: string,
    query: PaginationQuery & { status?: LoanStatus },
  ) {
    const rows = await this.prisma.loan.findMany({
      where: { communityId, ...(query.status && { status: query.status }) },
      include: {
        ...summaryInclude,
        // The latest "problem reported" event: who raised it and why.
        events: {
          where: { toStatus: 'DISPUTED' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { actor: { select: { id: true, displayName: true } } },
        },
      },
      orderBy: { id: 'desc' },
      ...cursorArgs(query),
    });
    const page = toPage(rows, query.limit);
    return {
      ...page,
      items: await Promise.all(
        page.items.map(async (row) => {
          const dispute = row.events[0];
          return {
            ...(await this.toSummary(row, 'moderator')),
            dispute: dispute
              ? {
                  reason: dispute.note,
                  raisedBy: dispute.actor,
                  raisedAt: dispute.createdAt,
                }
              : null,
          };
        }),
      ),
    };
  }

  async get(user: User, loanId: string) {
    const { role } = await this.access(user, loanId);
    const row = await this.prisma.loan.findUniqueOrThrow({
      where: { id: loanId },
      include: detailInclude,
    });
    return this.toDetail(row, role, user.id);
  }

  /**
   * Who the viewer is to this loan: borrower, lender, or a moderator of its
   * community. Anyone else gets 404 (loans are private).
   */
  async access(user: User, loanId: string): Promise<LoanAccess> {
    const loan = await this.prisma.loan.findUnique({ where: { id: loanId } });
    if (!loan) throw this.notFound('Loan not found');
    if (loan.borrowerId === user.id) return { loan, role: 'borrower' };
    if (loan.lenderId === user.id) return { loan, role: 'lender' };

    const membership = await this.users.findMembership(
      user.id,
      loan.communityId,
    );
    if (
      hasCommunityPermission(
        user.platformRole,
        membership,
        Permission.LOANS_RESOLVE_DISPUTES,
      )
    ) {
      return { loan, role: 'moderator' };
    }
    throw this.notFound('Loan not found');
  }

  // ── Transitions ────────────────────────────────────────────────

  /** approve / reject / cancel / pickup / return / dispute by a participant. */
  async act(
    user: User,
    loanId: string,
    action: Exclude<LoanAction, 'resolve' | 'mark_overdue' | 'expire'>,
    note?: string,
  ) {
    const { loan, role } = await this.access(user, loanId);
    if (role === 'moderator') {
      throw new AppException(
        ErrorCode.LOAN_INVALID_TRANSITION,
        HttpStatus.CONFLICT,
        {
          params: { action, status: loan.status, role },
        },
      );
    }
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const to = nextLoanStatus(action, role, loan.status);
      const data: Prisma.LoanUncheckedUpdateManyInput = { status: to };

      switch (action) {
        case 'approve': {
          const listing = await this.lockListing(tx, loan.listingId);
          if (!listing || listing.deletedAt || listing.status !== 'ACTIVE') {
            throw new AppException(
              ErrorCode.LISTING_NOT_AVAILABLE,
              HttpStatus.CONFLICT,
            );
          }
          if (loan.endsAt <= now) {
            throw new AppException(
              ErrorCode.LISTING_UNAVAILABLE_FOR_DATES,
              HttpStatus.CONFLICT,
              {
                params: { reason: 'past', available: 0 },
              },
            );
          }
          await this.assertCapacity(
            tx,
            listing,
            loan.startsAt,
            loan.endsAt,
            loan.quantity,
            loan.id,
          );
          Object.assign(data, {
            decidedAt: now,
            // The total was quoted from the price snapshot; from here on it's fixed.
            paymentStatus:
              (loan.totalMinor ?? 0) > 0 ? 'PENDING' : 'NOT_REQUIRED',
          });
          break;
        }
        case 'reject':
          Object.assign(data, {
            decidedAt: now,
            rejectionReason: note ?? null,
          });
          break;
        case 'cancel':
          Object.assign(data, { cancelledAt: now });
          break;
        case 'pickup':
          Object.assign(data, { pickedUpAt: now });
          break;
        case 'return':
          Object.assign(data, { returnedAt: now });
          break;
        case 'dispute':
          if (
            loan.status === 'RETURNED' &&
            loan.returnedAt &&
            now.getTime() - loan.returnedAt.getTime() > DISPUTE_WINDOW_MS
          ) {
            throw new AppException(
              ErrorCode.LOAN_INVALID_TRANSITION,
              HttpStatus.CONFLICT,
              {
                message: 'Returned loans can be disputed for 7 days',
                params: {
                  action,
                  status: loan.status,
                  role,
                  reason: 'window_closed',
                },
              },
            );
          }
          break;
      }

      await this.applyTransition(tx, loan, action, role, data, user.id, note);
    });
    const counterpart = role === 'borrower' ? loan.lenderId : loan.borrowerId;
    const notification: Partial<
      Record<typeof action, [NotificationTypeKey, string[]]>
    > = {
      approve: ['loan.approved', [loan.borrowerId]],
      reject: ['loan.rejected', [loan.borrowerId]],
      cancel: ['loan.cancelled', [counterpart]],
      return: ['loan.returned', [loan.borrowerId]],
      dispute: ['loan.disputed', [counterpart]],
    };
    const target = notification[action];
    if (target) await this.notifyLoan(loanId, target[0], target[1], user);
    return this.get(user, loanId);
  }

  // ── Extending the due date ─────────────────────────────────────

  /** Borrower asks for a later due date; replaces any pending ask. */
  async requestExtension(
    user: User,
    loanId: string,
    input: RequestExtensionInput,
  ) {
    const { loan, role } = await this.access(user, loanId);
    const endsAt = new Date(input.endsAt);
    if (role !== 'borrower' || !EXTENDABLE.includes(loan.status)) {
      throw this.extensionConflict(loan.status, role, 'request_extension');
    }
    if (endsAt <= loan.endsAt) {
      throw this.validation('endsAt', 'Must be after the current due date');
    }
    if (endsAt.getTime() - loan.startsAt.getTime() > MAX_LOAN_DAYS * DAY_MS) {
      throw this.validation('endsAt', `At most ${MAX_LOAN_DAYS} days in total`);
    }
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.loan.updateMany({
        where: { id: loan.id, status: loan.status },
        data: { extensionEndsAt: endsAt, extensionNote: input.note ?? null },
      });
      if (!count) throw this.extensionConflict(loan.status, role);
      await tx.loanEvent.create({
        data: {
          loanId: loan.id,
          fromStatus: loan.status,
          toStatus: loan.status,
          actorId: user.id,
          kind: 'extension_requested',
          extendedTo: endsAt,
          note: input.note ?? null,
        },
      });
    });
    await this.notifyLoan(
      loanId,
      'loan.extension_requested',
      [loan.lenderId],
      user,
      { requestedDueAt: endsAt.toISOString() },
    );
    return this.get(user, loanId);
  }

  /**
   * Lender answers a pending extension. Approving checks the extra days are
   * free, moves the due date, re-prices from the price snapshot and, for an
   * overdue loan, puts it back to "picked up".
   */
  async decideExtension(
    user: User,
    loanId: string,
    approve: boolean,
    reason?: string,
  ) {
    const { loan, role } = await this.access(user, loanId);
    const action = approve ? 'approve_extension' : 'decline_extension';
    if (
      role !== 'lender' ||
      !EXTENDABLE.includes(loan.status) ||
      !loan.extensionEndsAt
    ) {
      throw this.extensionConflict(loan.status, role, action);
    }
    const newEndsAt = loan.extensionEndsAt;
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const data: Prisma.LoanUncheckedUpdateManyInput = {
        extensionEndsAt: null,
        extensionNote: null,
      };
      let toStatus = loan.status;
      if (approve) {
        if (newEndsAt <= now) {
          throw new AppException(
            ErrorCode.LISTING_UNAVAILABLE_FOR_DATES,
            HttpStatus.CONFLICT,
            { params: { reason: 'past', available: 0 } },
          );
        }
        const listing = await this.lockListing(tx, loan.listingId);
        if (!listing) throw this.notFound('Listing not found');
        await this.assertCapacity(
          tx,
          listing,
          loan.endsAt,
          newEndsAt,
          loan.quantity,
          loan.id,
        );
        const { totalMinor } = quoteLoan({
          ...loan,
          depositMinor: null,
          endsAt: newEndsAt,
        });
        if (totalMinor > MAX_TOTAL_MINOR) {
          throw this.validation('endsAt', 'The total is too large');
        }
        const payments = await tx.payment.findMany({
          where: { loanId: loan.id },
          select: { status: true, amountMinor: true },
        });
        const paid = amountPaid(payments);
        toStatus = loan.status === 'OVERDUE' ? 'PICKED_UP' : loan.status;
        Object.assign(data, {
          status: toStatus,
          endsAt: newEndsAt,
          totalMinor,
          // A new due date deserves a new "return soon" reminder.
          returnReminderSentAt: null,
          paymentStatus:
            loan.paymentStatus === 'WAIVED' || totalMinor === 0
              ? loan.paymentStatus
              : paid >= totalMinor
                ? 'PAID'
                : 'PENDING',
        });
      }
      const { count } = await tx.loan.updateMany({
        where: {
          id: loan.id,
          status: loan.status,
          extensionEndsAt: newEndsAt,
        },
        data,
      });
      if (!count) throw this.extensionConflict(loan.status, role, action);
      await tx.loanEvent.create({
        data: {
          loanId: loan.id,
          fromStatus: loan.status,
          toStatus,
          actorId: user.id,
          kind: approve ? 'extension_approved' : 'extension_declined',
          extendedTo: newEndsAt,
          note: reason ?? null,
        },
      });
    });
    await this.notifyLoan(
      loanId,
      approve ? 'loan.extension_approved' : 'loan.extension_declined',
      [loan.borrowerId],
      user,
      { requestedDueAt: newEndsAt.toISOString() },
    );
    return this.get(user, loanId);
  }

  private extensionConflict(
    status: LoanStatus,
    role: string,
    action = 'extend',
  ): AppException {
    return new AppException(
      ErrorCode.LOAN_INVALID_TRANSITION,
      HttpStatus.CONFLICT,
      {
        message: `A ${role} can't ${action} a ${status} loan`,
        params: { action, status, role },
      },
    );
  }

  /** A moderator closes a dispute (audited). */
  async resolve(
    user: User,
    communityId: string,
    loanId: string,
    outcome: 'RETURNED' | 'CANCELLED',
    note: string,
  ) {
    const loan = await this.prisma.loan.findFirst({
      where: { id: loanId, communityId },
    });
    if (!loan) throw this.notFound('Loan not found');
    if (loan.borrowerId === user.id || loan.lenderId === user.id) {
      // Another moderator has to judge it.
      throw new AppException(ErrorCode.LOAN_OWN_DISPUTE, HttpStatus.FORBIDDEN, {
        message: "You can't resolve a dispute on your own loan",
      });
    }
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const to = nextLoanStatus('resolve', 'moderator', loan.status, outcome);
      await this.applyTransition(
        tx,
        loan,
        'resolve',
        'moderator',
        {
          status: to,
          ...(to === 'RETURNED' && !loan.returnedAt && { returnedAt: now }),
          ...(to === 'CANCELLED' && { cancelledAt: now }),
        },
        user.id,
        note,
      );
      await this.audit.record(
        {
          action: 'loan.dispute_resolved',
          entityType: 'loan',
          entityId: loanId,
          communityId,
          metadata: { outcome, note },
        },
        tx,
      );
    });
    await this.notifyLoan(
      loanId,
      'loan.resolved',
      [loan.borrowerId, loan.lenderId],
      user,
    );
    return this.get(user, loanId);
  }

  /**
   * Background job (Phase 9): PICKED_UP loans past their end date become
   * OVERDUE. Returns how many changed. Safe to run concurrently.
   */
  async markOverdue(now = new Date()): Promise<number> {
    const due = await this.prisma.loan.findMany({
      where: { status: 'PICKED_UP', endsAt: { lt: now } },
      select: { id: true },
      take: 500,
    });
    let changed = 0;
    for (const { id } of due) {
      changed += await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.loan.updateMany({
          where: { id, status: 'PICKED_UP' },
          data: {
            status: nextLoanStatus('mark_overdue', 'system', 'PICKED_UP'),
          },
        });
        if (count) {
          await tx.loanEvent.create({
            data: {
              loanId: id,
              fromStatus: 'PICKED_UP',
              toStatus: 'OVERDUE',
              actorId: null,
              note: 'Return date passed',
            },
          });
        }
        return count;
      });
      if (await this.isStatus(id, 'OVERDUE')) {
        const parties = await this.prisma.loan.findUniqueOrThrow({
          where: { id },
          select: { borrowerId: true, lenderId: true },
        });
        await this.notifyLoan(id, 'loan.overdue', [
          parties.borrowerId,
          parties.lenderId,
        ]);
      }
    }
    return changed;
  }

  /**
   * Background job: requests the owner didn't answer before the start time
   * are cancelled (the borrower is told and can request new dates).
   */
  async expireStaleRequests(now = new Date()): Promise<number> {
    const stale = await this.prisma.loan.findMany({
      where: { status: 'REQUESTED', startsAt: { lte: now } },
      select: { id: true, borrowerId: true },
      take: 500,
    });
    let changed = 0;
    for (const loan of stale) {
      const count = await this.prisma.$transaction(async (tx) => {
        const result = await tx.loan.updateMany({
          where: { id: loan.id, status: 'REQUESTED' },
          data: {
            status: nextLoanStatus('expire', 'system', 'REQUESTED'),
            cancelledAt: now,
          },
        });
        if (result.count) {
          await tx.loanEvent.create({
            data: {
              loanId: loan.id,
              fromStatus: 'REQUESTED',
              toStatus: 'CANCELLED',
              actorId: null,
              note: 'Expired: not answered before the start time',
            },
          });
        }
        return result.count;
      });
      if (count)
        await this.notifyLoan(loan.id, 'loan.request_expired', [
          loan.borrowerId,
        ]);
      changed += count;
    }
    return changed;
  }

  /** Background job: one "return due soon" reminder, within 24 h of the end. */
  async sendReturnReminders(now = new Date()): Promise<number> {
    const due = await this.prisma.loan.findMany({
      where: {
        status: 'PICKED_UP',
        returnReminderSentAt: null,
        endsAt: { gt: now, lte: new Date(now.getTime() + DAY_MS) },
      },
      select: { id: true, borrowerId: true },
      take: 500,
    });
    let sent = 0;
    for (const loan of due) {
      // Claim it first so concurrent runs never send twice.
      const { count } = await this.prisma.loan.updateMany({
        where: { id: loan.id, returnReminderSentAt: null },
        data: { returnReminderSentAt: now },
      });
      if (!count) continue;
      await this.notifyLoan(loan.id, 'loan.return_due', [loan.borrowerId]);
      sent++;
    }
    return sent;
  }

  // ── Helpers ────────────────────────────────────────────────────

  private async isStatus(id: string, status: LoanStatus): Promise<boolean> {
    return (await this.prisma.loan.count({ where: { id, status } })) > 0;
  }

  /** Notifies about a loan with the names/dates the templates need. */
  private async notifyLoan(
    loanId: string,
    type: NotificationTypeKey,
    recipients: string[],
    actor?: Pick<User, 'id' | 'displayName'>,
    extra: Record<string, string> = {},
  ): Promise<void> {
    const loan = await this.prisma.loan.findUnique({
      where: { id: loanId },
      select: {
        communityId: true,
        endsAt: true,
        listing: { select: { title: true } },
        community: { select: { timezone: true } },
      },
    });
    if (!loan) return;
    await this.notifications.notify(
      recipients,
      type,
      {
        loanId,
        communityId: loan.communityId,
        listingTitle: loan.listing.title,
        actorName: actor?.displayName,
        dueAt: loan.endsAt.toISOString(),
        timeZone: loan.community.timezone,
        ...extra,
      },
      { exclude: actor?.id },
    );
  }

  /**
   * Updates only if the status is still what was read (so two simultaneous
   * actions can't both win) and records the history event.
   */
  private async applyTransition(
    tx: Prisma.TransactionClient,
    loan: Loan,
    action: LoanAction,
    role: LoanRole,
    data: Prisma.LoanUncheckedUpdateManyInput,
    actorId: string,
    note?: string,
  ): Promise<void> {
    const { count } = await tx.loan.updateMany({
      where: { id: loan.id, status: loan.status },
      data,
    });
    if (!count) {
      const current = await tx.loan.findUniqueOrThrow({
        where: { id: loan.id },
      });
      nextLoanStatus(action, role, current.status); // throws with the real status
    }
    await tx.loanEvent.create({
      data: {
        loanId: loan.id,
        fromStatus: loan.status,
        toStatus: data.status as LoanStatus,
        actorId,
        note: note ?? null,
      },
    });
  }

  /** Locks the listing row so concurrent approvals are checked one at a time. */
  private async lockListing(
    tx: Prisma.TransactionClient,
    listingId: string,
  ): Promise<Listing | null> {
    await tx.$queryRaw`SELECT 1 FROM "listings" WHERE "id" = ${listingId}::uuid FOR UPDATE`;
    return tx.listing.findUnique({ where: { id: listingId } });
  }

  /** Loans that hold units during [start, end). Overdue loans hold them until returned. */
  private occupyingOverlap(start: Date, end: Date): Prisma.LoanWhereInput {
    return {
      OR: [
        {
          status: { in: ['APPROVED', 'PICKED_UP'] },
          startsAt: { lt: end },
          endsAt: { gt: start },
        },
        { status: 'OVERDUE', startsAt: { lt: end } },
      ],
    };
  }

  /**
   * No double-booking: blocked dates refuse outright; otherwise the units
   * already lent out in the window plus this request must fit the quantity.
   */
  private async assertCapacity(
    tx: Prisma.TransactionClient,
    listing: Listing,
    startsAt: Date,
    endsAt: Date,
    quantity: number,
    excludeLoanId?: string,
  ): Promise<void> {
    const blocked = await tx.listingBlockedPeriod.count({
      where: {
        listingId: listing.id,
        startsAt: { lt: endsAt },
        endsAt: { gt: startsAt },
      },
    });
    if (blocked) {
      throw new AppException(
        ErrorCode.LISTING_UNAVAILABLE_FOR_DATES,
        HttpStatus.CONFLICT,
        {
          params: { reason: 'blocked', available: 0 },
        },
      );
    }
    const booked = await tx.loan.aggregate({
      where: {
        listingId: listing.id,
        ...(excludeLoanId && { id: { not: excludeLoanId } }),
        ...this.occupyingOverlap(startsAt, endsAt),
      },
      _sum: { quantity: true },
    });
    const available = listing.quantity - (booked._sum.quantity ?? 0);
    if (quantity > available) {
      throw new AppException(
        ErrorCode.LISTING_UNAVAILABLE_FOR_DATES,
        HttpStatus.CONFLICT,
        {
          params: { reason: 'booked', available: Math.max(0, available) },
        },
      );
    }
  }

  private async toSummary(row: LoanSummaryRow, role: LoanAccess['role']) {
    const cover = row.listing.photos[0];
    const strip = ({ phone: _phone, ...rest }: typeof row.borrower) => rest;
    return {
      id: row.id,
      communityId: row.communityId,
      status: row.status,
      myRole: role,
      allowedActions:
        role === 'moderator' ? [] : allowedLoanActions(role, row.status),
      quantity: row.quantity,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      listing: {
        id: row.listing.id,
        title: row.listing.title,
        coverPhotoUrl: cover
          ? await this.storage.downloadUrl(cover.storageKey)
          : null,
      },
      borrower: strip(row.borrower),
      lender: strip(row.lender),
      pricing: toPricingView(row),
      totalMinor: row.totalMinor,
      depositMinor: row.depositMinor,
      currency: row.currency,
      paymentStatus: row.paymentStatus,
      amountPaidMinor: amountPaid(row.payments),
      createdAt: row.createdAt,
    };
  }

  private async toDetail(
    row: LoanDetailRow,
    role: LoanAccess['role'],
    viewerId: string,
  ) {
    const counterpart =
      role === 'borrower'
        ? row.lender
        : role === 'lender'
          ? row.borrower
          : null;
    return {
      ...(await this.toSummary(row, role)),
      borrowerMessage: row.borrowerMessage,
      rejectionReason: row.rejectionReason,
      decidedAt: row.decidedAt,
      pickedUpAt: row.pickedUpAt,
      returnedAt: row.returnedAt,
      cancelledAt: row.cancelledAt,
      /** A pending ask to keep the item longer (lender approves or declines). */
      extensionRequest: row.extensionEndsAt
        ? { endsAt: row.extensionEndsAt, note: row.extensionNote }
        : null,
      /** The other party's phone, once the loan is approved (to arrange pickup). */
      counterpartPhone:
        counterpart && CONTACT_VISIBLE.includes(row.status)
          ? counterpart.phone
          : null,
      events: row.events.map((e) => ({
        id: e.id,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        actor: e.actor,
        note: e.note,
        /** null = status change; "extension_requested|approved|declined" otherwise. */
        kind: e.kind,
        extendedTo: e.extendedTo,
        createdAt: e.createdAt,
      })),
      reviews: {
        mine: row.reviews.find((r) => r.reviewerId === viewerId) ?? null,
        theirs: row.reviews.find((r) => r.reviewerId !== viewerId) ?? null,
      },
    };
  }

  private validation(field: string, message: string): AppException {
    return new AppException(
      ErrorCode.VALIDATION_FAILED,
      HttpStatus.BAD_REQUEST,
      {
        message: 'Request validation failed',
        details: [{ field, message }],
      },
    );
  }

  private notFound(message: string): AppException {
    return new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
      message,
    });
  }
}
