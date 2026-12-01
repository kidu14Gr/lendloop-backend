/**
 * Stable, machine-readable error codes returned in every error response.
 *
 * Clients (web/mobile) translate these codes into the user's language
 * (English / Amharic) — the API never returns user-facing translated text for
 * errors. Codes are part of the public API contract: add new ones freely, but
 * never rename or repurpose an existing code.
 *
 * Domain-specific codes (e.g. LOAN_OVERLAP) are added by their feature modules
 * in later phases.
 */
export const ErrorCode = {
  // Generic HTTP-level errors
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  UNPROCESSABLE_ENTITY: 'UNPROCESSABLE_ENTITY',
  TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',

  // Identity & access (Phase 3)
  /** The account is suspended by an admin. */
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  /** The account is permanently banned. */
  ACCOUNT_BANNED: 'ACCOUNT_BANNED',
  /** The account was deleted (in Clerk); its data is anonymized. */
  ACCOUNT_DELETED: 'ACCOUNT_DELETED',
  /** The sign-in has neither an email nor a phone number. */
  CONTACT_REQUIRED: 'CONTACT_REQUIRED',
  /** The email/phone already belongs to another account. */
  IDENTITY_CONFLICT: 'IDENTITY_CONFLICT',
  /** Clerk could not be reached while creating the account. Retry later. */
  IDENTITY_PROVIDER_UNAVAILABLE: 'IDENTITY_PROVIDER_UNAVAILABLE',
  /** The user is not an active member of the community in the URL. */
  NOT_COMMUNITY_MEMBER: 'NOT_COMMUNITY_MEMBER',
  /** A webhook's signature, timestamp or headers are invalid. */
  WEBHOOK_SIGNATURE_INVALID: 'WEBHOOK_SIGNATURE_INVALID',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Fallback mapping used when an exception carries only an HTTP status. */
export const STATUS_TO_ERROR_CODE: Readonly<Record<number, ErrorCode>> = {
  400: ErrorCode.BAD_REQUEST,
  401: ErrorCode.UNAUTHORIZED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  405: ErrorCode.METHOD_NOT_ALLOWED,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  415: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
  422: ErrorCode.UNPROCESSABLE_ENTITY,
  429: ErrorCode.TOO_MANY_REQUESTS,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};
