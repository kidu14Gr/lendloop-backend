import { createHmac, randomUUID } from 'node:crypto';
import {
  AuthTokenVerifier,
  type IdentityProfile,
  IdentityProvider,
  InvalidTokenError,
  type VerifiedToken,
} from '../../src/modules/auth/identity/identity.types.js';

/** Accepts tokens shaped `test:<clerkId>`; anything else is invalid. */
class FakeTokenVerifier extends AuthTokenVerifier {
  verify(token: string): Promise<VerifiedToken> {
    if (!token.startsWith('test:')) {
      return Promise.reject(new InvalidTokenError('bad test token'));
    }
    return Promise.resolve({ subject: token.slice('test:'.length) });
  }
}

/** In-memory "Clerk": tests register the profiles it should return. */
class FakeIdentityProvider extends IdentityProvider {
  private readonly profiles = new Map<string, IdentityProfile>();
  unavailable = false;

  set(profile: IdentityProfile): void {
    this.profiles.set(profile.externalId, profile);
  }

  getProfile(externalId: string): Promise<IdentityProfile> {
    const profile = this.profiles.get(externalId);
    if (this.unavailable || !profile) {
      return Promise.reject(new Error(`no fake profile for ${externalId}`));
    }
    return Promise.resolve(profile);
  }
}

export const fakeTokenVerifier = new FakeTokenVerifier();
export const fakeIdentityProvider = new FakeIdentityProvider();

/** `Authorization` header value for a fake Clerk user. */
export const bearer = (clerkId: string): string => `Bearer test:${clerkId}`;

/** Registers a fake Clerk profile and returns it. */
export function fakeClerkUser(
  overrides: Partial<IdentityProfile> = {},
): IdentityProfile {
  const id = overrides.externalId ?? `user_${randomUUID().slice(0, 8)}`;
  const profile: IdentityProfile = {
    externalId: id,
    email: `${id}@example.com`,
    phone: null,
    firstName: 'Test',
    lastName: 'User',
    username: null,
    avatarUrl: null,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
  fakeIdentityProvider.set(profile);
  return profile;
}

/**
 * Signs a payload like Clerk (Svix / Standard Webhooks) does, so the real
 * verification code runs in tests.
 */
export function signClerkWebhook(
  body: string,
  secret = process.env.CLERK_WEBHOOK_SIGNING_SECRET ?? '',
  timestamp = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const id = `msg_${randomUUID()}`;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return {
    'content-type': 'application/json',
    'svix-id': id,
    'svix-timestamp': String(timestamp),
    'svix-signature': `v1,${signature}`,
  };
}
