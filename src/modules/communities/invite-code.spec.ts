import {
  generateInviteCode,
  INVITE_CODE_LENGTH,
  inviteCodeState,
  normalizeInviteCode,
} from './invite-code.js';

describe('invite codes', () => {
  it('generates unambiguous codes', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateInviteCode();
      expect(code).toHaveLength(INVITE_CODE_LENGTH);
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]+$/);
    }
  });

  it('normalizes user input', () => {
    expect(normalizeInviteCode(' k7mq-2xra ')).toBe('K7MQ2XRA');
  });

  it('computes the state', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    const base = {
      revokedAt: null,
      expiresAt: null,
      maxUses: null,
      usedCount: 3,
    };
    expect(inviteCodeState(base, now)).toBe('ACTIVE');
    expect(inviteCodeState({ ...base, revokedAt: now }, now)).toBe('REVOKED');
    expect(
      inviteCodeState(
        { ...base, expiresAt: new Date('2026-05-31T00:00:00Z') },
        now,
      ),
    ).toBe('EXPIRED');
    expect(inviteCodeState({ ...base, maxUses: 3 }, now)).toBe('USED_UP');
    expect(inviteCodeState({ ...base, maxUses: 4 }, now)).toBe('ACTIVE');
  });
});
