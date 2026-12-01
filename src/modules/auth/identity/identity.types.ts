/**
 * Provider-neutral contracts. Guards and services depend on these abstract
 * classes (also used as DI tokens), never on Clerk directly, so tests can
 * swap in fakes and a provider change stays inside `identity/`.
 */

/** Result of a successfully verified bearer token. */
export interface VerifiedToken {
  /** The provider's user id (Clerk: `user_…`). */
  subject: string;
  sessionId?: string;
}

/** The token is missing a subject, expired, badly signed, or from another app. */
export class InvalidTokenError extends Error {
  override name = 'InvalidTokenError';
}

export abstract class AuthTokenVerifier {
  /** Resolves the token's subject, or throws InvalidTokenError. */
  abstract verify(token: string): Promise<VerifiedToken>;
}

/** A user's profile as the identity provider knows it. */
export interface IdentityProfile {
  externalId: string;
  /** Lower-cased. */
  email: string | null;
  /** E.164 (`+2519…`). Null when missing or not E.164. */
  phone: string | null;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  avatarUrl: string | null;
  /** When the provider last changed this profile; orders out-of-order webhooks. */
  updatedAt: Date;
}

export abstract class IdentityProvider {
  /** Fetches the current profile. Throws if the provider is unreachable. */
  abstract getProfile(externalId: string): Promise<IdentityProfile>;
}
