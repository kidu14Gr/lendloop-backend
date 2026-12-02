import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { Env } from '../../config/env.schema.js';

export interface GoogleProfile {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

/** Checks a Google ID token (from Google Identity Services on the web/app). Swappable in tests. */
export abstract class GoogleVerifier {
  abstract readonly enabled: boolean;
  abstract verify(idToken: string): Promise<GoogleProfile>;
}

const GOOGLE_KEYS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/oauth2/v3/certs'),
);

@Injectable()
export class JoseGoogleVerifier extends GoogleVerifier {
  private readonly clientId?: string;
  readonly enabled: boolean;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.clientId =
      config.get('GOOGLE_CLIENT_ID', { infer: true }) || undefined;
    this.enabled = Boolean(this.clientId);
  }

  async verify(idToken: string): Promise<GoogleProfile> {
    if (!this.clientId) {
      throw new AppException(
        ErrorCode.GOOGLE_SIGN_IN_DISABLED,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    try {
      const { payload } = await jwtVerify(idToken, GOOGLE_KEYS, {
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience: this.clientId,
      });
      if (typeof payload.sub !== 'string' || typeof payload.email !== 'string')
        throw new Error('missing claims');
      return {
        subject: payload.sub,
        email: payload.email.toLowerCase(),
        emailVerified: payload.email_verified === true,
        name: typeof payload.name === 'string' ? payload.name : null,
        picture: typeof payload.picture === 'string' ? payload.picture : null,
      };
    } catch {
      throw new AppException(
        ErrorCode.GOOGLE_TOKEN_INVALID,
        HttpStatus.UNAUTHORIZED,
      );
    }
  }
}
