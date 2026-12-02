import { HttpStatus, Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';

/** OWASP-recommended Argon2id parameters (19 MiB, 2 iterations). */
const HASH_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** The most-used passwords (plus local favourites). Rejected outright. */
const COMMON = new Set([
  'password',
  'password1',
  'password123',
  '12345678',
  '123456789',
  '1234567890',
  '87654321',
  '11111111',
  '00000000',
  'qwertyui',
  'qwerty123',
  'qwertyuiop',
  '1q2w3e4r',
  '1qaz2wsx',
  'iloveyou',
  'abc12345',
  'abcd1234',
  'asdfghjk',
  'letmein1',
  'welcome1',
  'sunshine',
  'football',
  'baseball',
  'princess',
  'monkey12',
  'dragon12',
  'admin123',
  'passw0rd',
  'trustno1',
  'superman',
  'michael1',
  'ethiopia',
  'ethiopia1',
  'addisababa',
  'lendloop',
  'lendloop1',
  'selam123',
  'amharic1',
  'habesha1',
  'abyssinia',
]);

export type WeakPasswordReason =
  'common' | 'repetitive' | 'contains_identifier';

@Injectable()
export class PasswordService {
  /** A real hash compared when the account doesn't exist, so timing doesn't reveal it. */
  private dummyHash?: Promise<string>;

  hash(password: string): Promise<string> {
    return argon2.hash(password, HASH_OPTIONS);
  }

  async verify(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  /** Spends the same time as verify() and always fails. */
  async verifyDummy(password: string): Promise<false> {
    this.dummyHash ??= argon2.hash('lendloop-timing-equalizer', HASH_OPTIONS);
    await argon2.verify(await this.dummyHash, password).catch(() => false);
    return false;
  }

  needsRehash(hash: string): boolean {
    return argon2.needsRehash(hash, HASH_OPTIONS);
  }

  /** Length is checked by the request schema (8–128); this catches easy guesses. */
  weakness(
    password: string,
    identifiers: (string | null | undefined)[] = [],
  ): WeakPasswordReason | null {
    const lower = password.toLowerCase();
    if (COMMON.has(lower)) return 'common';
    if (
      /^(.)\1+$/.test(password) ||
      /^(?:0123456789|1234567890|abcdefghij)/i.test(password)
    )
      return 'repetitive';
    for (const id of identifiers) {
      const part = id?.toLowerCase().split('@')[0]?.replace(/^\+/, '');
      if (part && part.length >= 4 && lower.includes(part))
        return 'contains_identifier';
    }
    return null;
  }

  /** Throws PASSWORD_TOO_WEAK with the reason. */
  assertStrong(
    password: string,
    identifiers: (string | null | undefined)[] = [],
  ): void {
    const reason = this.weakness(password, identifiers);
    if (reason) {
      throw new AppException(
        ErrorCode.PASSWORD_TOO_WEAK,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { params: { reason } },
      );
    }
  }
}
