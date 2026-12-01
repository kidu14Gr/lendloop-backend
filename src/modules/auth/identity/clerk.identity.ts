import { verifyToken } from '@clerk/backend';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema.js';
import { profileFromClerkUserJson } from './clerk-user.mapper.js';
import {
  AuthTokenVerifier,
  type IdentityProfile,
  IdentityProvider,
  InvalidTokenError,
  type VerifiedToken,
} from './identity.types.js';

const CLERK_API_URL = 'https://api.clerk.com/v1';
const CLERK_API_TIMEOUT_MS = 5000;

/**
 * Verifies Clerk session tokens (short-lived JWTs sent as
 * `Authorization: Bearer …` by the web and mobile apps).
 *
 * With CLERK_JWT_KEY set, verification is fully local. Otherwise Clerk's
 * JWKS is fetched with the secret key and cached by the SDK.
 */
@Injectable()
export class ClerkTokenVerifier extends AuthTokenVerifier {
  private readonly options: Parameters<typeof verifyToken>[1];

  constructor(config: ConfigService<Env, true>) {
    super();
    const authorizedParties = config.get('CLERK_AUTHORIZED_PARTIES', {
      infer: true,
    });
    this.options = {
      secretKey: config.get('CLERK_SECRET_KEY', { infer: true }),
      jwtKey: config.get('CLERK_JWT_KEY', { infer: true }),
      authorizedParties: authorizedParties.length
        ? authorizedParties
        : undefined,
    };
  }

  async verify(token: string): Promise<VerifiedToken> {
    let payload: Awaited<ReturnType<typeof verifyToken>>;
    try {
      payload = await verifyToken(token, this.options);
    } catch (error) {
      throw new InvalidTokenError(
        error instanceof Error ? error.message : 'Token verification failed',
        { cause: error },
      );
    }
    if (!payload.sub) throw new InvalidTokenError('Token has no subject');
    return { subject: payload.sub, sessionId: payload.sid };
  }
}

/**
 * Reads user profiles from Clerk's Backend API. Used once per user, on the
 * first authenticated request (in case the webhook has not arrived yet).
 */
@Injectable()
export class ClerkIdentityProvider extends IdentityProvider {
  private readonly secretKey: string;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.secretKey = config.get('CLERK_SECRET_KEY', { infer: true });
  }

  async getProfile(externalId: string): Promise<IdentityProfile> {
    const response = await fetch(
      `${CLERK_API_URL}/users/${encodeURIComponent(externalId)}`,
      {
        headers: { Authorization: `Bearer ${this.secretKey}` },
        signal: AbortSignal.timeout(CLERK_API_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      throw new Error(
        `Clerk GET /users/${externalId} failed with HTTP ${response.status}`,
      );
    }
    return profileFromClerkUserJson(await response.json());
  }
}
