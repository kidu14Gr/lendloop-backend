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
  /** The account was deleted; its data is anonymized. */
  ACCOUNT_DELETED: 'ACCOUNT_DELETED',
  /** The sign-in has neither an email nor a phone number. */
  CONTACT_REQUIRED: 'CONTACT_REQUIRED',
  /** The email/phone already belongs to another account. */
  IDENTITY_CONFLICT: 'IDENTITY_CONFLICT',
  /** The user is not an active member of the community in the URL. */
  NOT_COMMUNITY_MEMBER: 'NOT_COMMUNITY_MEMBER',

  // Authentication (own system)
  /** An account with this email or phone already exists — sign in instead. */
  ACCOUNT_EXISTS: 'ACCOUNT_EXISTS',
  /** Wrong email/phone or password (deliberately vague). */
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  /** The email/phone isn't verified yet; a new code was sent (params: verificationId, channel, destination). */
  ACCOUNT_NOT_VERIFIED: 'ACCOUNT_NOT_VERIFIED',
  /** Wrong, expired or used code (params.reason: wrong | expired | too_many_attempts; params.attemptsLeft). */
  VERIFICATION_INVALID: 'VERIFICATION_INVALID',
  /** Slow down: too many attempts (params.retryAfterSeconds). */
  TOO_MANY_ATTEMPTS: 'TOO_MANY_ATTEMPTS',
  /** The password is too easy to guess (params.reason: common | repetitive | contains_identifier). */
  PASSWORD_TOO_WEAK: 'PASSWORD_TOO_WEAK',
  /** The current password is wrong (when changing it). */
  CURRENT_PASSWORD_INVALID: 'CURRENT_PASSWORD_INVALID',
  /** The session ended (signed out, expired or revoked) — sign in again. */
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  /** Google sign-in isn't configured on this server. */
  GOOGLE_SIGN_IN_DISABLED: 'GOOGLE_SIGN_IN_DISABLED',
  /** The Google sign-in could not be verified. */
  GOOGLE_TOKEN_INVALID: 'GOOGLE_TOKEN_INVALID',

  // Communities & membership (Phase 4)
  /** The community is closed to new activity. */
  COMMUNITY_INACTIVE: 'COMMUNITY_INACTIVE',
  /** Another community already uses this slug. */
  SLUG_TAKEN: 'SLUG_TAKEN',
  /** This community only accepts applications with an invite code. */
  INVITE_CODE_REQUIRED: 'INVITE_CODE_REQUIRED',
  /** The invite code is unknown, revoked, expired, used up, or for another community. */
  INVITE_CODE_INVALID: 'INVITE_CODE_INVALID',
  /** The user is already an active member. */
  ALREADY_MEMBER: 'ALREADY_MEMBER',
  /** An application is already waiting for review. */
  MEMBERSHIP_PENDING: 'MEMBERSHIP_PENDING',
  /** The membership is suspended; an admin must reinstate it. */
  MEMBERSHIP_SUSPENDED: 'MEMBERSHIP_SUSPENDED',
  /** The action doesn't apply to the membership's current status (params: status, action). */
  MEMBERSHIP_INVALID_TRANSITION: 'MEMBERSHIP_INVALID_TRANSITION',
  /** The community must keep at least one active admin. */
  LAST_ADMIN: 'LAST_ADMIN',
  /** Admins can't suspend or change the role of their own membership. */
  CANNOT_TARGET_SELF: 'CANNOT_TARGET_SELF',

  // Categories & catalog (Phase 5)
  /** The parent category can't be used (params.reason: not_found | self | too_deep | has_children | scope | community). */
  CATEGORY_INVALID_PARENT: 'CATEGORY_INVALID_PARENT',
  /** The category is inactive, from another community, or not allowed on this tab (params.reason). */
  CATEGORY_NOT_USABLE: 'CATEGORY_NOT_USABLE',

  // Listings, photos & uploads (Phase 6)
  /** Only the listing's owner (or a moderator, for status/removal) may do this. */
  NOT_LISTING_OWNER: 'NOT_LISTING_OWNER',
  /** The catalog template is unknown or inactive. */
  CATALOG_ITEM_NOT_USABLE: 'CATALOG_ITEM_NOT_USABLE',
  /** The listing already has the maximum number of photos (params.max). */
  PHOTO_LIMIT_REACHED: 'PHOTO_LIMIT_REACHED',
  /** Nothing was uploaded under that key yet, or it belongs to another record. */
  UPLOAD_NOT_FOUND: 'UPLOAD_NOT_FOUND',
  /** The uploaded file is too large (params.maxBytes). */
  UPLOAD_TOO_LARGE: 'UPLOAD_TOO_LARGE',
  /** Blocked dates overlap another blocked period of the same listing. */
  BLOCKED_PERIOD_OVERLAP: 'BLOCKED_PERIOD_OVERLAP',

  // Loans, payments & reviews (Phase 7)
  /** You can't borrow your own item. */
  LOAN_OWN_LISTING: 'LOAN_OWN_LISTING',
  /** The listing is paused, archived, deleted or a draft. */
  LISTING_NOT_AVAILABLE: 'LISTING_NOT_AVAILABLE',
  /** Not enough units free for those dates (params.reason: booked | blocked; params.available). */
  LISTING_UNAVAILABLE_FOR_DATES: 'LISTING_UNAVAILABLE_FOR_DATES',
  /** You already have an open request for this item on overlapping dates. */
  LOAN_DUPLICATE_REQUEST: 'LOAN_DUPLICATE_REQUEST',
  /** That action isn't allowed for your role in the loan's current status (params: action, status, role). */
  LOAN_INVALID_TRANSITION: 'LOAN_INVALID_TRANSITION',
  /** Moderators can't resolve a dispute on a loan they're part of. */
  LOAN_OWN_DISPUTE: 'LOAN_OWN_DISPUTE',
  /** The listing still has approved, active or disputed loans. */
  LISTING_HAS_ACTIVE_LOANS: 'LISTING_HAS_ACTIVE_LOANS',
  /** Payments can't be recorded for this loan now (params.reason: free | not_approved | closed). */
  PAYMENT_NOT_ALLOWED: 'PAYMENT_NOT_ALLOWED',
  /** A review can't be written for this loan (params.reason: not_returned | window_closed | not_participant). */
  REVIEW_NOT_ALLOWED: 'REVIEW_NOT_ALLOWED',
  /** You already reviewed this loan. */
  REVIEW_ALREADY_EXISTS: 'REVIEW_ALREADY_EXISTS',

  // Neighbor Share & chat (Phase 8)
  /** The post is closed, fulfilled, expired or deleted. */
  SHARE_POST_CLOSED: 'SHARE_POST_CLOSED',
  /** You can't respond to your own post. */
  SHARE_OWN_POST: 'SHARE_OWN_POST',
  /** You already responded to this post. */
  SHARE_ALREADY_RESPONDED: 'SHARE_ALREADY_RESPONDED',
  /** That action doesn't apply to the response now (params: action, status). */
  SHARE_RESPONSE_INVALID_TRANSITION: 'SHARE_RESPONSE_INVALID_TRANSITION',

  // Moderation & admin (Phase 10)
  /** The reported item doesn't exist in this community, or you can't see it. */
  REPORT_TARGET_NOT_FOUND: 'REPORT_TARGET_NOT_FOUND',
  /** You can't report yourself or your own content. */
  CANNOT_REPORT_SELF: 'CANNOT_REPORT_SELF',
  /** You already have an open report about this item. */
  REPORT_DUPLICATE: 'REPORT_DUPLICATE',
  /** Moderators can't handle a report about their own content or account. */
  REPORT_ABOUT_YOU: 'REPORT_ABOUT_YOU',
  /** The report is already closed, or the action doesn't apply (params: action, status). */
  REPORT_INVALID_TRANSITION: 'REPORT_INVALID_TRANSITION',
  /** The platform must keep at least one active super admin. */
  LAST_SUPER_ADMIN: 'LAST_SUPER_ADMIN',
  /** Unknown platform setting key. */
  SETTING_UNKNOWN: 'SETTING_UNKNOWN',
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
