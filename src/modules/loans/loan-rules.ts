import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { LoanStatus } from '../../generated/prisma/client.js';

/**
 * Rental loan lifecycle:
 *
 *  REQUESTED ──approve──► APPROVED ──pickup──► PICKED_UP ──return──► RETURNED
 *     │ │                    │                    │  ▲                  │
 *     │ reject             cancel        (job) overdue│return          dispute (7 days)
 *     │ ▼                    ▼                    ▼  │                  ▼
 *     │ REJECTED          CANCELLED              OVERDUE ──dispute──► DISPUTED
 *     └──cancel (borrower)──►                                          │
 *                                                       moderator resolves → RETURNED | CANCELLED
 *
 * The lender confirms handover (pickup) and the item coming back (return),
 * because the lender is the one at risk.
 */
export type LoanAction =
  | 'approve'
  | 'reject'
  | 'cancel'
  | 'pickup'
  | 'return'
  | 'dispute'
  | 'resolve'
  | 'mark_overdue'
  | 'expire';

export type LoanRole = 'borrower' | 'lender' | 'moderator' | 'system';

interface Transition {
  action: LoanAction;
  role: LoanRole;
  from: readonly LoanStatus[];
  to: readonly LoanStatus[];
}

const TRANSITIONS: readonly Transition[] = [
  { action: 'approve', role: 'lender', from: ['REQUESTED'], to: ['APPROVED'] },
  { action: 'reject', role: 'lender', from: ['REQUESTED'], to: ['REJECTED'] },
  {
    action: 'cancel',
    role: 'borrower',
    from: ['REQUESTED', 'APPROVED'],
    to: ['CANCELLED'],
  },
  { action: 'cancel', role: 'lender', from: ['APPROVED'], to: ['CANCELLED'] },
  { action: 'pickup', role: 'lender', from: ['APPROVED'], to: ['PICKED_UP'] },
  {
    action: 'return',
    role: 'lender',
    from: ['PICKED_UP', 'OVERDUE'],
    to: ['RETURNED'],
  },
  {
    action: 'dispute',
    role: 'borrower',
    from: ['PICKED_UP', 'OVERDUE', 'RETURNED'],
    to: ['DISPUTED'],
  },
  {
    action: 'dispute',
    role: 'lender',
    from: ['PICKED_UP', 'OVERDUE', 'RETURNED'],
    to: ['DISPUTED'],
  },
  {
    action: 'resolve',
    role: 'moderator',
    from: ['DISPUTED'],
    to: ['RETURNED', 'CANCELLED'],
  },
  {
    action: 'mark_overdue',
    role: 'system',
    from: ['PICKED_UP'],
    to: ['OVERDUE'],
  },
  // Requests not answered before their start time.
  { action: 'expire', role: 'system', from: ['REQUESTED'], to: ['CANCELLED'] },
];

/** Statuses in which the item is (or will be) out with the borrower. */
export const OCCUPYING_STATUSES: readonly LoanStatus[] = [
  'APPROVED',
  'PICKED_UP',
  'OVERDUE',
];

/** Loans that still block deleting the listing. */
export const OPEN_STATUSES: readonly LoanStatus[] = [
  ...OCCUPYING_STATUSES,
  'DISPUTED',
];

/**
 * The status after `action` by `role`, or 409 LOAN_INVALID_TRANSITION.
 * `target` picks the outcome when an action has several (resolve).
 */
export function nextLoanStatus(
  action: LoanAction,
  role: LoanRole,
  current: LoanStatus,
  target?: LoanStatus,
): LoanStatus {
  const transition = TRANSITIONS.find(
    (t) => t.action === action && t.role === role && t.from.includes(current),
  );
  const to = transition && (target ?? transition.to[0]);
  if (!transition || !to || !transition.to.includes(to)) {
    throw new AppException(
      ErrorCode.LOAN_INVALID_TRANSITION,
      HttpStatus.CONFLICT,
      {
        message: `A ${role} can't ${action} a ${current} loan`,
        params: { action, status: current, role },
      },
    );
  }
  return to;
}

/** Actions a participant can take now — the apps show these as buttons. */
export function allowedLoanActions(
  role: LoanRole,
  status: LoanStatus,
): LoanAction[] {
  return [
    ...new Set(
      TRANSITIONS.filter((t) => t.role === role && t.from.includes(status)).map(
        (t) => t.action,
      ),
    ),
  ];
}
