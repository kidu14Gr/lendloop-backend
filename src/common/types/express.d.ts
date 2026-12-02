import 'express-serve-static-core';
import type {
  CommunityRole,
  MembershipStatus,
  User,
} from '../../generated/prisma/client.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** Correlation id set by RequestIdMiddleware; echoed in the `x-request-id` header. */
    requestId: string;
    /** Sign-in session of the access token, set by AuthGuard. */
    authSessionId?: string;
    /** Authenticated user, set by AuthGuard (absent on @Public() routes). */
    user?: User;
    /** Caller's membership in `:communityId`, set by PermissionsGuard on community routes. */
    membership?: {
      communityId: string;
      role: CommunityRole;
      status: MembershipStatus;
    };
  }
}
