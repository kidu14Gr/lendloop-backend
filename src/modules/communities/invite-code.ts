import { randomInt } from 'node:crypto';

/** No 0/O, 1/I/L: codes get read aloud and typed on phones. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const INVITE_CODE_LENGTH = 8;

/** Random code like `K7MQ2XRA` (31^8 ≈ 8.5 × 10^11 combinations). */
export function generateInviteCode(): string {
  let code = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
}

/** What a user typed (`k7mq-2xra `) → stored form (`K7MQ2XRA`). */
export function normalizeInviteCode(input: string): string {
  return input.replace(/[\s-]/g, '').toUpperCase();
}

export type InviteCodeState = 'ACTIVE' | 'REVOKED' | 'EXPIRED' | 'USED_UP';

export function inviteCodeState(
  code: {
    revokedAt: Date | null;
    expiresAt: Date | null;
    maxUses: number | null;
    usedCount: number;
  },
  now = new Date(),
): InviteCodeState {
  if (code.revokedAt) return 'REVOKED';
  if (code.expiresAt && code.expiresAt <= now) return 'EXPIRED';
  if (code.maxUses !== null && code.usedCount >= code.maxUses) return 'USED_UP';
  return 'ACTIVE';
}
