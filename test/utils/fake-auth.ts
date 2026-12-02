import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../src/common/errors/app.exception.js';
import { ErrorCode } from '../../src/common/errors/error-codes.js';
import {
  type GoogleProfile,
  GoogleVerifier,
} from '../../src/modules/auth/google-verifier.js';
import {
  type SmsMessage,
  SmsSender,
} from '../../src/modules/notifications/channels/sms-sender.js';

/** Accepts tokens shaped `google:<subject>:<email>` (`:unverified` suffix = unverified email). */
class FakeGoogleVerifier extends GoogleVerifier {
  readonly enabled = true;

  verify(idToken: string): Promise<GoogleProfile> {
    const [prefix, subject, email, flag] = idToken.split(':');
    if (prefix !== 'google' || !subject || !email) {
      return Promise.reject(
        new AppException(
          ErrorCode.GOOGLE_TOKEN_INVALID,
          HttpStatus.UNAUTHORIZED,
        ),
      );
    }
    return Promise.resolve({
      subject,
      email,
      emailVerified: flag !== 'unverified',
      name: 'Google User',
      picture: null,
    });
  }
}

/** Records SMS instead of sending. */
class FakeSmsSender extends SmsSender {
  readonly sent: SmsMessage[] = [];

  send(message: SmsMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

export const fakeGoogle = new FakeGoogleVerifier();
export const fakeSms = new FakeSmsSender();

/** The 6-digit code inside a message body. */
export function codeFrom(text: string | undefined): string {
  const match = /\b(\d{6})\b/.exec(text ?? '');
  if (!match) throw new Error(`No code in: ${text}`);
  return match[1]!;
}
