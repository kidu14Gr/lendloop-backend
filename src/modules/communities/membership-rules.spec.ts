import { AppException } from '../../common/errors/app.exception.js';
import {
  assertCanApply,
  type MembershipAction,
  nextMembershipStatus,
} from './membership-rules.js';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof AppException ? error.code : 'NOT_APP_EXCEPTION';
  }
}

describe('membership rules', () => {
  it.each([
    ['approve', 'PENDING', 'ACTIVE'],
    ['reject', 'PENDING', 'REJECTED'],
    ['suspend', 'ACTIVE', 'SUSPENDED'],
    ['reinstate', 'SUSPENDED', 'ACTIVE'],
    ['leave', 'ACTIVE', 'LEFT'],
    ['leave', 'PENDING', 'LEFT'],
  ] as const)('%s: %s → %s', (action, from, to) => {
    expect(nextMembershipStatus(action, from)).toBe(to);
  });

  it.each([
    ['approve', 'ACTIVE'],
    ['approve', 'REJECTED'],
    ['reject', 'ACTIVE'],
    ['suspend', 'PENDING'],
    ['reinstate', 'ACTIVE'],
    ['leave', 'SUSPENDED'],
    ['leave', 'LEFT'],
  ] as [
    MembershipAction,
    'ACTIVE' | 'REJECTED' | 'PENDING' | 'SUSPENDED' | 'LEFT',
  ][])('rejects %s from %s', (action, from) => {
    expect(codeOf(() => nextMembershipStatus(action, from))).toBe(
      'MEMBERSHIP_INVALID_TRANSITION',
    );
  });

  it('decides who may apply', () => {
    expect(codeOf(() => assertCanApply(undefined))).toBeUndefined();
    expect(codeOf(() => assertCanApply('REJECTED'))).toBeUndefined();
    expect(codeOf(() => assertCanApply('LEFT'))).toBeUndefined();
    expect(codeOf(() => assertCanApply('PENDING'))).toBe('MEMBERSHIP_PENDING');
    expect(codeOf(() => assertCanApply('ACTIVE'))).toBe('ALREADY_MEMBER');
    expect(codeOf(() => assertCanApply('SUSPENDED'))).toBe(
      'MEMBERSHIP_SUSPENDED',
    );
  });
});
