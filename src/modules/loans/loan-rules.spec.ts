import { AppException } from '../../common/errors/app.exception.js';
import { allowedLoanActions, nextLoanStatus } from './loan-rules.js';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof AppException ? error.code : 'OTHER';
  }
};

describe('loan rules', () => {
  it.each([
    ['approve', 'lender', 'REQUESTED', 'APPROVED'],
    ['reject', 'lender', 'REQUESTED', 'REJECTED'],
    ['cancel', 'borrower', 'REQUESTED', 'CANCELLED'],
    ['cancel', 'borrower', 'APPROVED', 'CANCELLED'],
    ['cancel', 'lender', 'APPROVED', 'CANCELLED'],
    ['pickup', 'lender', 'APPROVED', 'PICKED_UP'],
    ['return', 'lender', 'PICKED_UP', 'RETURNED'],
    ['return', 'lender', 'OVERDUE', 'RETURNED'],
    ['dispute', 'borrower', 'RETURNED', 'DISPUTED'],
    ['dispute', 'lender', 'OVERDUE', 'DISPUTED'],
    ['mark_overdue', 'system', 'PICKED_UP', 'OVERDUE'],
    ['expire', 'system', 'REQUESTED', 'CANCELLED'],
  ] as const)('%s by %s: %s → %s', (action, role, from, to) => {
    expect(nextLoanStatus(action, role, from)).toBe(to);
  });

  it.each([
    ['approve', 'borrower', 'REQUESTED'], // only the lender approves
    ['cancel', 'lender', 'REQUESTED'], // lender rejects instead
    ['pickup', 'borrower', 'APPROVED'], // lender confirms handover
    ['return', 'borrower', 'PICKED_UP'], // lender confirms it came back
    ['cancel', 'borrower', 'PICKED_UP'], // too late to cancel
    ['approve', 'lender', 'CANCELLED'],
    ['dispute', 'borrower', 'REQUESTED'],
  ] as const)('refuses %s by %s from %s', (action, role, from) => {
    expect(codeOf(() => nextLoanStatus(action, role, from))).toBe(
      'LOAN_INVALID_TRANSITION',
    );
  });

  it('lets moderators resolve a dispute to RETURNED or CANCELLED only', () => {
    expect(nextLoanStatus('resolve', 'moderator', 'DISPUTED', 'RETURNED')).toBe(
      'RETURNED',
    );
    expect(
      nextLoanStatus('resolve', 'moderator', 'DISPUTED', 'CANCELLED'),
    ).toBe('CANCELLED');
    expect(
      codeOf(() =>
        nextLoanStatus('resolve', 'moderator', 'DISPUTED', 'APPROVED'),
      ),
    ).toBe('LOAN_INVALID_TRANSITION');
  });

  it('lists the actions each side can take', () => {
    expect(allowedLoanActions('lender', 'REQUESTED')).toEqual([
      'approve',
      'reject',
    ]);
    expect(allowedLoanActions('borrower', 'REQUESTED')).toEqual(['cancel']);
    expect(allowedLoanActions('lender', 'APPROVED')).toEqual([
      'cancel',
      'pickup',
    ]);
    expect(allowedLoanActions('borrower', 'RETURNED')).toEqual(['dispute']);
    expect(allowedLoanActions('borrower', 'REJECTED')).toEqual([]);
  });
});
