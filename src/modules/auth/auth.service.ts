import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import {
  maskEmail,
  maskPhone,
  normalizePhone,
} from '../../common/utils/phone.js';
import type {
  Locale,
  User,
  VerificationChannel,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  RateLimiter,
  tooManyAttempts,
} from '../../infra/rate-limit/rate-limiter.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { SignUpInput } from './auth.schemas.js';
import { GoogleVerifier } from './google-verifier.js';
import { PasswordService } from './password.service.js';
import { type RequestMeta, SessionsService } from './sessions.service.js';
import { TokenService } from './token.service.js';
import { type SentCode, VerificationService } from './verification.service.js';

/** Failed sign-ins per account before a 15-minute lock. */
const MAX_FAILED_SIGN_INS = 10;
const LOCK_WINDOW_SECONDS = 15 * 60;

/** What sign-in endpoints return (the controller moves the refresh token into a cookie). */
export interface AuthResult {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
  user: {
    id: string;
    displayName: string;
    email: string | null;
    phone: string | null;
    locale: Locale;
  };
}

type Identifier =
  { kind: 'email'; value: string } | { kind: 'phone'; value: string };

/** "almaz@x.et" → email; anything else is tried as a phone number. */
function parseIdentifier(raw: string): Identifier | null {
  const value = raw.trim();
  if (value.includes('@')) return { kind: 'email', value: value.toLowerCase() };
  const phone = normalizePhone(value);
  return phone ? { kind: 'phone', value: phone } : null;
}

const isVerified = (user: User, id: Identifier) =>
  id.kind === 'email'
    ? Boolean(user.emailVerifiedAt)
    : Boolean(user.phoneVerifiedAt);

/**
 * LendLoop's own authentication: email or phone + password with a verification
 * code, Google sign-in, rotating refresh sessions, password reset. Rate limits
 * and lockouts protect against guessing; responses never reveal more than
 * needed (sign-in errors are vague, password reset always "succeeds").
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly sessions: SessionsService,
    private readonly verification: VerificationService,
    private readonly google: GoogleVerifier,
    private readonly limiter: RateLimiter,
    private readonly audit: AuditService,
  ) {}

  // ── Sign up ────────────────────────────────────────────────────

  /** Creates the account (unverified) and sends a code to the email or phone. */
  async signUp(
    input: SignUpInput,
    locale: Locale,
    meta: RequestMeta,
  ): Promise<SentCode> {
    await this.limiter.enforce(`signup-ip:${meta.ip}`, 10, 3600);

    const id: Identifier | null =
      input.method === 'email'
        ? { kind: 'email', value: input.email.toLowerCase() }
        : (() => {
            const phone = normalizePhone(input.phone);
            return phone ? { kind: 'phone' as const, value: phone } : null;
          })();
    if (!id) {
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        HttpStatus.BAD_REQUEST,
        {
          message: 'Request validation failed',
          details: [{ field: 'phone', message: 'Not a valid phone number' }],
        },
      );
    }
    this.passwords.assertStrong(input.password, [id.value, input.displayName]);

    const existing = await this.prisma.user.findFirst({
      where: { [id.kind]: id.value, deletedAt: null },
    });
    if (existing && isVerified(existing, id)) {
      throw new AppException(ErrorCode.ACCOUNT_EXISTS, HttpStatus.CONFLICT);
    }

    const passwordHash = await this.passwords.hash(input.password);
    const userLocale = input.locale ?? locale;
    // An unfinished sign-up for the same identifier is simply restarted.
    const user = existing
      ? await this.prisma.user.update({
          where: { id: existing.id },
          data: {
            passwordHash,
            displayName: input.displayName,
            locale: userLocale,
            passwordChangedAt: new Date(),
          },
        })
      : await this.prisma.user.create({
          data: {
            [id.kind]: id.value,
            displayName: input.displayName,
            passwordHash,
            locale: userLocale,
            passwordChangedAt: new Date(),
          },
        });

    return this.verification.send({
      userId: user.id,
      purpose: 'SIGN_UP',
      channel: id.kind === 'email' ? 'EMAIL' : 'SMS',
      destination: id.value,
      locale: user.locale,
    });
  }

  /** Confirms the code, marks the email/phone verified and signs in. */
  async verifySignUp(
    verificationId: string,
    code: string,
    meta: RequestMeta,
  ): Promise<AuthResult> {
    const row = await this.verification.verify(verificationId, code, 'SIGN_UP');
    const now = new Date();
    const user = await this.prisma.user.update({
      where: { id: row.userId },
      data:
        row.channel === 'EMAIL'
          ? { emailVerifiedAt: now }
          : { phoneVerifiedAt: now },
    });
    await this.audit.record({
      action: 'auth.verified',
      entityType: 'user',
      entityId: user.id,
      actorId: user.id,
      metadata: { channel: row.channel },
    });
    return this.issue(user, meta);
  }

  resendCode(verificationId: string, locale: Locale): Promise<SentCode> {
    return this.verification.resend(verificationId, locale);
  }

  // ── Sign in ────────────────────────────────────────────────────

  async signIn(
    identifier: string,
    password: string,
    meta: RequestMeta,
  ): Promise<AuthResult> {
    const id = parseIdentifier(identifier);
    if (!id) throw this.invalidCredentials();

    const lockKey = `signin:${id.value}`;
    const lock = await this.limiter.isBlocked(lockKey, MAX_FAILED_SIGN_INS);
    if (!lock.allowed) throw tooManyAttempts(lock.retryAfterSeconds);
    await this.limiter.enforce(`signin-ip:${meta.ip}`, 50, LOCK_WINDOW_SECONDS);

    const user = await this.prisma.user.findFirst({
      where: { [id.kind]: id.value, deletedAt: null },
    });
    const ok = user?.passwordHash
      ? await this.passwords.verify(user.passwordHash, password)
      : await this.passwords.verifyDummy(password);
    if (!user || !ok) {
      await this.limiter.hit(lockKey, MAX_FAILED_SIGN_INS, LOCK_WINDOW_SECONDS);
      throw this.invalidCredentials();
    }
    await this.limiter.reset(lockKey);

    if (!isVerified(user, id)) {
      const sent = await this.verification.sendOrReuse({
        userId: user.id,
        purpose: 'SIGN_UP',
        channel: id.kind === 'email' ? 'EMAIL' : 'SMS',
        destination: id.value,
        locale: user.locale,
      });
      throw new AppException(
        ErrorCode.ACCOUNT_NOT_VERIFIED,
        HttpStatus.FORBIDDEN,
        {
          params: {
            verificationId: sent.verificationId,
            channel: sent.channel,
            destination: sent.destination,
          },
        },
      );
    }
    if (this.passwords.needsRehash(user.passwordHash!)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await this.passwords.hash(password) },
      });
    }
    return this.issue(user, meta);
  }

  /** Google sign-in / sign-up. Links to an existing account with the same email. */
  async signInWithGoogle(
    idToken: string,
    locale: Locale,
    meta: RequestMeta,
  ): Promise<AuthResult> {
    const profile = await this.google.verify(idToken);
    if (!profile.emailVerified)
      throw new AppException(
        ErrorCode.GOOGLE_TOKEN_INVALID,
        HttpStatus.UNAUTHORIZED,
      );

    const linked = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerUserId: {
          provider: 'GOOGLE',
          providerUserId: profile.subject,
        },
      },
      include: { user: true },
    });
    let user = linked?.user;

    if (!user) {
      const byEmail = await this.prisma.user.findFirst({
        where: { email: profile.email, deletedAt: null },
      });
      if (byEmail) {
        // Google proves the email. An unverified sign-up for this email may have
        // been started by someone else, so its password is discarded.
        user = byEmail.emailVerifiedAt
          ? byEmail
          : await this.prisma.user.update({
              where: { id: byEmail.id },
              data: { emailVerifiedAt: new Date(), passwordHash: null },
            });
      } else {
        user = await this.prisma.user.create({
          data: {
            email: profile.email,
            emailVerifiedAt: new Date(),
            displayName:
              profile.name?.slice(0, 120) || profile.email.split('@')[0]!,
            avatarUrl: profile.picture,
            locale,
          },
        });
      }
      await this.prisma.oAuthAccount.create({
        data: {
          userId: user.id,
          provider: 'GOOGLE',
          providerUserId: profile.subject,
          email: profile.email,
        },
      });
    }
    return this.issue(user, meta);
  }

  // ── Sessions ───────────────────────────────────────────────────

  async refresh(refreshToken: string, meta: RequestMeta): Promise<AuthResult> {
    const rotated = await this.sessions.rotate(refreshToken, meta);
    const user = await this.prisma.user.findUnique({
      where: { id: rotated.userId },
    });
    if (!user)
      throw new AppException(
        ErrorCode.SESSION_EXPIRED,
        HttpStatus.UNAUTHORIZED,
      );
    this.assertCanSignIn(user);
    const access = await this.tokens.issue({
      userId: user.id,
      sessionId: rotated.sessionId,
    });
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: rotated.refreshToken,
      refreshTokenExpiresAt: rotated.expiresAt,
      user: this.summary(user),
    };
  }

  /** Revokes the session behind a refresh token (sign-out). Unknown tokens are ignored. */
  async signOut(refreshToken: string): Promise<void> {
    await this.sessions.revokeByToken(refreshToken);
  }

  // ── Passwords ──────────────────────────────────────────────────

  /**
   * Sends a reset code if the account exists. The response looks the same
   * either way, so it can't be used to discover who has an account.
   */
  async forgotPassword(
    identifier: string,
    locale: Locale,
    meta: RequestMeta,
  ): Promise<SentCode> {
    await this.limiter.enforce(`forgot-ip:${meta.ip}`, 10, 3600);
    const id = parseIdentifier(identifier);
    const user = id
      ? await this.prisma.user.findFirst({
          where: { [id.kind]: id.value, deletedAt: null },
        })
      : null;
    const channel: VerificationChannel = id?.kind === 'phone' ? 'SMS' : 'EMAIL';

    const decoy = (): SentCode => ({
      verificationId: randomUUID(),
      channel,
      destination: id
        ? id.kind === 'email'
          ? maskEmail(id.value)
          : maskPhone(id.value)
        : '',
      expiresAt: new Date(Date.now() + 600_000),
      resendAfterSeconds: 60,
    });
    if (!id || !user || !isVerified(user, id)) return decoy();
    try {
      // A repeat request within the cooldown returns the code still in force.
      return await this.verification.sendOrReuse({
        userId: user.id,
        purpose: 'PASSWORD_RESET',
        channel,
        destination: id.value,
        locale: user.locale,
      });
    } catch (error) {
      // Throttled real accounts answer like unknown ones (no enumeration).
      if (
        error instanceof AppException &&
        error.code === ErrorCode.TOO_MANY_ATTEMPTS
      )
        return decoy();
      throw error;
    }
  }

  /** Sets a new password with a reset code and signs out every other device. */
  async resetPassword(
    verificationId: string,
    code: string,
    password: string,
    meta: RequestMeta,
  ): Promise<AuthResult> {
    const row = await this.verification.verify(
      verificationId,
      code,
      'PASSWORD_RESET',
    );
    const current = await this.prisma.user.findUniqueOrThrow({
      where: { id: row.userId },
    });
    this.passwords.assertStrong(password, [
      current.email,
      current.phone,
      current.displayName,
    ]);

    const user = await this.prisma.user.update({
      where: { id: row.userId },
      data: {
        passwordHash: await this.passwords.hash(password),
        passwordChangedAt: new Date(),
      },
    });
    await this.sessions.revokeAll(user.id);
    await this.audit.record({
      action: 'auth.password_reset',
      entityType: 'user',
      entityId: user.id,
      actorId: user.id,
      metadata: { channel: row.channel },
    });
    return this.issue(user, meta);
  }

  /** Signed-in change; other devices are signed out. */
  async changePassword(
    user: User,
    sessionId: string,
    current: string | undefined,
    next: string,
  ): Promise<void> {
    if (
      user.passwordHash &&
      !(current && (await this.passwords.verify(user.passwordHash, current)))
    ) {
      throw new AppException(
        ErrorCode.CURRENT_PASSWORD_INVALID,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    this.passwords.assertStrong(next, [
      user.email,
      user.phone,
      user.displayName,
    ]);
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await this.passwords.hash(next),
        passwordChangedAt: new Date(),
      },
    });
    await this.sessions.revokeAll(user.id, sessionId);
    await this.audit.record({
      action: 'auth.password_changed',
      entityType: 'user',
      entityId: user.id,
      actorId: user.id,
    });
  }

  // ── Helpers ────────────────────────────────────────────────────

  private async issue(user: User, meta: RequestMeta): Promise<AuthResult> {
    this.assertCanSignIn(user);
    const session = await this.sessions.create(user.id, meta);
    const access = await this.tokens.issue({
      userId: user.id,
      sessionId: session.sessionId,
    });
    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: session.refreshToken,
      refreshTokenExpiresAt: session.expiresAt,
      user: this.summary(user),
    };
  }

  assertCanSignIn(user: User): void {
    if (user.deletedAt)
      throw new AppException(ErrorCode.ACCOUNT_DELETED, HttpStatus.FORBIDDEN);
    if (user.status === 'SUSPENDED')
      throw new AppException(ErrorCode.ACCOUNT_SUSPENDED, HttpStatus.FORBIDDEN);
    if (user.status === 'BANNED')
      throw new AppException(ErrorCode.ACCOUNT_BANNED, HttpStatus.FORBIDDEN);
  }

  private summary(user: User): AuthResult['user'] {
    return {
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      phone: user.phone,
      locale: user.locale,
    };
  }

  private invalidCredentials(): AppException {
    return new AppException(
      ErrorCode.INVALID_CREDENTIALS,
      HttpStatus.UNAUTHORIZED,
      {
        message: 'Wrong email/phone or password',
      },
    );
  }
}
