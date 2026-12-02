import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { jwtVerify, SignJWT } from 'jose';
import type { Env } from '../../config/env.schema.js';

const ISSUER = 'lendloop-api';
const AUDIENCE = 'lendloop';

export class InvalidTokenError extends Error {
  override name = 'InvalidTokenError';
}

export interface AccessClaims {
  userId: string;
  sessionId: string;
}

/**
 * Short-lived access tokens (JWT, HS256). They name the user and the session,
 * so revoking a session ends its access immediately (AuthGuard checks it).
 */
@Injectable()
export class TokenService {
  private readonly key: Uint8Array;
  private readonly ttlMinutes: number;

  constructor(config: ConfigService<Env, true>) {
    this.key = new TextEncoder().encode(
      config.get('AUTH_JWT_SECRET', { infer: true }),
    );
    this.ttlMinutes = config.get('ACCESS_TOKEN_TTL_MINUTES', { infer: true });
  }

  async issue(
    claims: AccessClaims,
  ): Promise<{ token: string; expiresAt: Date }> {
    const expiresAt = new Date(Date.now() + this.ttlMinutes * 60_000);
    const token = await new SignJWT({ sid: claims.sessionId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(claims.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(this.key);
    return { token, expiresAt };
  }

  async verify(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: ['HS256'],
      });
      if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
        throw new InvalidTokenError('Malformed token');
      }
      return { userId: payload.sub, sessionId: payload.sid };
    } catch (error) {
      throw error instanceof InvalidTokenError
        ? error
        : new InvalidTokenError('Invalid or expired token');
    }
  }
}
