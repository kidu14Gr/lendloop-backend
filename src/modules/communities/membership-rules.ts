import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { MembershipStatus } from '../../generated/prisma/client.js';

/**
 * Membership lifecycle:
 *
 *   apply ──► PENDING ──approve──► ACTIVE ──suspend──► SUSPENDED
 *                │                  │  ▲                  │
 *              reject             leave └────reinstate─────┘
 *                ▼                  ▼
 *            REJECTED             LEFT       (PENDING can also leave = withdraw)
 *
 * REJECTED and LEFT may apply again (back to PENDING).
 */
export type MembershipAction =
  'approve' | 'reject' | 'suspend' | 'reinstate' | 'leave';

const TRANSITIONS: Readonly<
  Record<
    MembershipAction,
    { from: readonly MembershipStatus[]; to: MembershipStatus }
  >
> = {
  approve: { from: ['PENDING'], to: 'ACTIVE' },
  reject: { from: ['PENDING'], to: 'REJECTED' },
  suspend: { from: ['ACTIVE'], to: 'SUSPENDED' },
  reinstate: { from: ['SUSPENDED'], to: 'ACTIVE' },
  leave: { from: ['PENDING', 'ACTIVE'], to: 'LEFT' },
};

/** The status after `action`, or 409 MEMBERSHIP_INVALID_TRANSITION. */
export function nextMembershipStatus(
  action: MembershipAction,
  current: MembershipStatus,
): MembershipStatus {
  const transition = TRANSITIONS[action];
  if (!transition.from.includes(current)) {
    throw new AppException(
      ErrorCode.MEMBERSHIP_INVALID_TRANSITION,
      HttpStatus.CONFLICT,
      {
        message: `Cannot ${action} a ${current} membership`,
        params: { action, status: current },
      },
    );
  }
  return transition.to;
}

/**
 * Whether a user with this existing membership may submit an application,
 * or the error explaining why not.
 */
export function assertCanApply(existing: MembershipStatus | undefined): void {
  switch (existing) {
    case undefined:
    case 'REJECTED':
    case 'LEFT':
      return;
    case 'PENDING':
      throw new AppException(ErrorCode.MEMBERSHIP_PENDING, HttpStatus.CONFLICT);
    case 'ACTIVE':
      throw new AppException(ErrorCode.ALREADY_MEMBER, HttpStatus.CONFLICT);
    case 'SUSPENDED':
      throw new AppException(
        ErrorCode.MEMBERSHIP_SUSPENDED,
        HttpStatus.FORBIDDEN,
      );
  }
}
