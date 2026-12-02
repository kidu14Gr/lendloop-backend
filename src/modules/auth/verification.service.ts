import {
  createHmac,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { maskEmail, maskPhone } from '../../common/utils/phone.js';
import type { Env } from '../../config/env.schema.js';
import type {
  Locale,
  VerificationChannel,
  VerificationCode,
  VerificationPurpose,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import {
  RateLimiter,
  tooManyAttempts,
} from '../../infra/rate-limit/rate-limiter.service.js';
import { EmailSender } from '../notifications/channels/email-sender.js';
import { SmsSender } from '../notifications/channels/sms-sender.js';

const CODE_TTL_MINUTES = 10;
const MAX_ATTEMPTS = 5;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_CODES_PER_HOUR = 5;

export interface SentCode {
  verificationId: string;
  channel: VerificationChannel;
  /** Masked destination for "we sent a code to …". */
  destination: string;
  expiresAt: Date;
  resendAfterSeconds: number;
}

function text(purpose: VerificationPurpose, locale: Locale, code: string) {
  const signUp = purpose === 'SIGN_UP';
  if (locale === 'am') {
    return {
      subject: `የLendLoop ኮድዎ፦ ${code}`,
      body: signUp
        ? `የLendLoop ማረጋገጫ ኮድዎ ${code} ነው። በ${CODE_TTL_MINUTES} ደቂቃ ውስጥ ጊዜው ያልፋል። ይህን ያልጠየቁ ከሆነ መልዕክቱን ችላ ይበሉ።`
        : `የLendLoop የይለፍ ቃል መቀየሪያ ኮድዎ ${code} ነው። በ${CODE_TTL_MINUTES} ደቂቃ ውስጥ ጊዜው ያልፋል። ይህን ያልጠየቁ ከሆነ መልዕክቱን ችላ ይበሉ።`,
    };
  }
  return {
    subject: `Your LendLoop code: ${code}`,
    body: signUp
      ? `Your LendLoop verification code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes. If you didn't request it, ignore this message.`
      : `Your LendLoop password reset code is ${code}. It expires in ${CODE_TTL_MINUTES} minutes. If you didn't request it, ignore this message.`,
  };
}

/**
 * 6-digit codes sent by email or SMS. Codes are stored as an HMAC (never in
 * clear), expire after 10 minutes, allow 5 attempts and are rate-limited per
 * destination (60 s cooldown per purpose, 5 codes per hour in total). A new code replaces older ones.
 */
@Injectable()
export class VerificationService {
  private readonly secret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiter,
    private readonly email: EmailSender,
    private readonly sms: SmsSender,
    config: ConfigService<Env, true>,
  ) {
    this.secret = config.get('AUTH_JWT_SECRET', { infer: true });
  }

  async send(input: {
    userId: string;
    purpose: VerificationPurpose;
    channel: VerificationChannel;
    destination: string;
    locale: Locale;
  }): Promise<SentCode> {
    const cooldown = await this.limiter.hit(
      `code-cooldown:${input.purpose}:${input.destination}`,
      1,
      RESEND_COOLDOWN_SECONDS,
      true,
    );
    if (!cooldown.allowed) throw tooManyAttempts(cooldown.retryAfterSeconds);
    await this.limiter.enforce(
      `code-hour:${input.destination}`,
      MAX_CODES_PER_HOUR,
      3600,
    );

    const id = randomUUID();
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expiresAt = new Date(Date.now() + CODE_TTL_MINUTES * 60_000);

    await this.prisma.$transaction([
      // Older codes for the same purpose stop working.
      this.prisma.verificationCode.updateMany({
        where: {
          userId: input.userId,
          purpose: input.purpose,
          consumedAt: null,
        },
        data: { consumedAt: new Date() },
      }),
      this.prisma.verificationCode.create({
        data: {
          id,
          userId: input.userId,
          purpose: input.purpose,
          channel: input.channel,
          destination: input.destination,
          codeHash: this.hash(id, code),
          expiresAt,
        },
      }),
    ]);

    const message = text(input.purpose, input.locale, code);
    if (input.channel === 'EMAIL') {
      await this.email.send({
        to: input.destination,
        subject: message.subject,
        text: message.body,
        html: `<p style="font-size:16px">${message.body.replace(code, `<strong style="font-size:24px;letter-spacing:4px">${code}</strong>`)}</p>`,
      });
    } else {
      await this.sms.send({ to: input.destination, body: message.body });
    }

    return {
      verificationId: id,
      channel: input.channel,
      destination:
        input.channel === 'EMAIL'
          ? maskEmail(input.destination)
          : maskPhone(input.destination),
      expiresAt,
      resendAfterSeconds: RESEND_COOLDOWN_SECONDS,
    };
  }

  /**
   * Sends a code, or — if one was sent moments ago (cooldown) — points to that
   * one instead of failing. Used when an unverified account tries to sign in.
   */
  async sendOrReuse(
    input: Parameters<VerificationService['send']>[0],
  ): Promise<SentCode> {
    try {
      return await this.send(input);
    } catch (error) {
      if (
        !(error instanceof AppException) ||
        error.code !== ErrorCode.TOO_MANY_ATTEMPTS
      )
        throw error;
      const latest = await this.prisma.verificationCode.findFirst({
        where: {
          userId: input.userId,
          purpose: input.purpose,
          consumedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!latest) throw error;
      return {
        verificationId: latest.id,
        channel: latest.channel,
        destination:
          latest.channel === 'EMAIL'
            ? maskEmail(latest.destination)
            : maskPhone(latest.destination),
        expiresAt: latest.expiresAt,
        resendAfterSeconds: Number(
          error.params?.retryAfterSeconds ?? RESEND_COOLDOWN_SECONDS,
        ),
      };
    }
  }

  /** Sends a fresh code to the same destination as an earlier one. */
  async resend(verificationId: string, locale: Locale): Promise<SentCode> {
    const previous = await this.prisma.verificationCode.findUnique({
      where: { id: verificationId },
    });
    if (!previous) throw this.invalid('expired');
    return this.send({
      userId: previous.userId,
      purpose: previous.purpose,
      channel: previous.channel,
      destination: previous.destination,
      locale,
    });
  }

  /** Checks a code and consumes it (single use). */
  async verify(
    verificationId: string,
    code: string,
    purpose: VerificationPurpose,
  ): Promise<VerificationCode> {
    const row = await this.prisma.verificationCode.findUnique({
      where: { id: verificationId },
    });
    if (
      !row ||
      row.purpose !== purpose ||
      row.consumedAt ||
      row.expiresAt <= new Date()
    ) {
      throw this.invalid('expired');
    }
    if (row.attempts >= MAX_ATTEMPTS) throw this.invalid('too_many_attempts');

    const expected = Buffer.from(row.codeHash, 'hex');
    const actual = Buffer.from(this.hash(row.id, code.trim()), 'hex');
    if (!timingSafeEqual(expected, actual)) {
      const updated = await this.prisma.verificationCode.update({
        where: { id: row.id },
        data: { attempts: { increment: 1 } },
      });
      const attemptsLeft = Math.max(0, MAX_ATTEMPTS - updated.attempts);
      throw this.invalid(
        attemptsLeft ? 'wrong' : 'too_many_attempts',
        attemptsLeft,
      );
    }

    // Consume atomically: two simultaneous correct submissions can't both win.
    const { count } = await this.prisma.verificationCode.updateMany({
      where: { id: row.id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    if (!count) throw this.invalid('expired');
    return row;
  }

  private hash(id: string, code: string): string {
    return createHmac('sha256', this.secret)
      .update(`${id}:${code}`)
      .digest('hex');
  }

  private invalid(
    reason: 'wrong' | 'expired' | 'too_many_attempts',
    attemptsLeft?: number,
  ): AppException {
    return new AppException(
      ErrorCode.VERIFICATION_INVALID,
      HttpStatus.UNPROCESSABLE_ENTITY,
      {
        params: { reason, ...(attemptsLeft !== undefined && { attemptsLeft }) },
      },
    );
  }
}
