import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type {
  Loan,
  Payment,
  PaymentStatus,
  Prisma,
  User,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { amountPaid, LoansService } from '../loans/loans.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';

/** Loans whose rental fee can be recorded (approved or later, not voided). */
const PAYABLE: Loan['status'][] = [
  'APPROVED',
  'PICKED_UP',
  'OVERDUE',
  'RETURNED',
  'DISPUTED',
];

function toView(p: Payment) {
  return {
    id: p.id,
    provider: p.provider,
    amountMinor: p.amountMinor,
    currency: p.currency,
    status: p.status,
    paidAt: p.paidAt,
    note: p.note,
    confirmedById: p.confirmedById,
    createdAt: p.createdAt,
  };
}

/**
 * Payments are record-only for now: neighbors pay each other in cash or by
 * mobile money, and the lender records what they received. Online providers
 * plug in later through `PaymentProvider` (only MANUAL exists today).
 *
 * The loan's `paymentStatus` is always derived from its payments:
 * paid ≥ total → PAID; otherwise PENDING, or WAIVED/REFUNDED when set.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly loans: LoansService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(user: User, loanId: string) {
    await this.loans.access(user, loanId);
    const payments = await this.prisma.payment.findMany({
      where: { loanId },
      orderBy: { createdAt: 'asc' },
    });
    return payments.map(toView);
  }

  /** The lender records money received (cash, telebirr, bank transfer…). */
  async record(
    user: User,
    loanId: string,
    input: { amountMinor: number; paidAt?: string; note?: string },
  ) {
    const loan = await this.lenderLoan(user, loanId);
    const view = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "loans" WHERE "id" = ${loanId}::uuid FOR UPDATE`;
      const payments = await tx.payment.findMany({ where: { loanId } });
      const remaining = (loan.totalMinor ?? 0) - amountPaid(payments);
      if (input.amountMinor > remaining) {
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          HttpStatus.BAD_REQUEST,
          {
            message: 'Request validation failed',
            details: [
              {
                field: 'amountMinor',
                message: `At most the remaining ${remaining}`,
              },
            ],
          },
        );
      }
      const payment = await tx.payment.create({
        data: {
          loanId,
          provider: 'MANUAL',
          amountMinor: input.amountMinor,
          currency: loan.currency ?? 'ETB',
          status: 'PAID',
          paidAt: input.paidAt ? new Date(input.paidAt) : new Date(),
          confirmedById: user.id,
          note: input.note ?? null,
        },
      });
      await this.syncStatus(tx, loan, [...payments, payment]);
      await this.audit.record(
        {
          action: 'payment.recorded',
          entityType: 'payment',
          entityId: payment.id,
          communityId: loan.communityId,
          metadata: { loanId, amountMinor: payment.amountMinor },
        },
        tx,
      );
      return toView(payment);
    });
    const listing = await this.prisma.listing.findUnique({
      where: { id: loan.listingId },
      select: { title: true },
    });
    await this.notifications.notify([loan.borrowerId], 'payment.recorded', {
      loanId,
      communityId: loan.communityId,
      listingTitle: listing?.title,
      actorName: user.displayName,
    });
    return view;
  }

  /** The lender lets the borrower off (e.g. a favour between neighbors). */
  async waive(user: User, loanId: string, note?: string) {
    const loan = await this.lenderLoan(user, loanId);
    await this.prisma.$transaction(async (tx) => {
      await tx.loan.update({
        where: { id: loanId },
        data: { paymentStatus: 'WAIVED' },
      });
      await this.audit.record(
        {
          action: 'payment.waived',
          entityType: 'loan',
          entityId: loanId,
          communityId: loan.communityId,
          metadata: { note: note ?? null },
        },
        tx,
      );
    });
    return { paymentStatus: 'WAIVED' as const };
  }

  /** The lender gave money back (e.g. the loan was cancelled after paying). */
  async refund(user: User, loanId: string, paymentId: string, note?: string) {
    const loan = await this.lenderLoan(user, loanId, { allowCancelled: true });
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.payment.updateMany({
        where: { id: paymentId, loanId, status: 'PAID' },
        data: { status: 'REFUNDED', note: note ?? undefined },
      });
      if (!count) {
        throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
          message: 'No paid payment with this id on the loan',
        });
      }
      const payments = await tx.payment.findMany({ where: { loanId } });
      await this.syncStatus(tx, loan, payments);
      await this.audit.record(
        {
          action: 'payment.refunded',
          entityType: 'payment',
          entityId: paymentId,
          communityId: loan.communityId,
          metadata: { loanId },
        },
        tx,
      );
      const refunded = payments.find((p) => p.id === paymentId);
      return refunded ? toView(refunded) : null;
    });
  }

  private async syncStatus(
    tx: Prisma.TransactionClient,
    loan: Loan,
    payments: Pick<Payment, 'status' | 'amountMinor'>[],
  ): Promise<void> {
    const paid = amountPaid(payments);
    const total = loan.totalMinor ?? 0;
    let status: PaymentStatus;
    if (paid >= total) status = 'PAID';
    else if (paid === 0 && payments.some((p) => p.status === 'REFUNDED'))
      status = 'REFUNDED';
    else if (paid === 0 && loan.paymentStatus === 'WAIVED') status = 'WAIVED';
    else status = 'PENDING';
    await tx.loan.update({
      where: { id: loan.id },
      data: { paymentStatus: status },
    });
  }

  private async lenderLoan(
    user: User,
    loanId: string,
    options: { allowCancelled?: boolean } = {},
  ): Promise<Loan> {
    const { loan, role } = await this.loans.access(user, loanId);
    if (role !== 'lender') {
      throw new AppException(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN, {
        message: 'Only the lender records payments',
      });
    }
    const reason =
      (loan.totalMinor ?? 0) === 0
        ? 'free'
        : PAYABLE.includes(loan.status) ||
            (options.allowCancelled && loan.status === 'CANCELLED')
          ? null
          : loan.status === 'REQUESTED'
            ? 'not_approved'
            : 'closed';
    if (reason) {
      throw new AppException(
        ErrorCode.PAYMENT_NOT_ALLOWED,
        HttpStatus.CONFLICT,
        {
          params: { reason },
        },
      );
    }
    return loan;
  }
}
