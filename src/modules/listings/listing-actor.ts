import type { Request } from 'express';
import type { User } from '../../generated/prisma/client.js';
import { hasCommunityPermission, Permission } from '../auth/permissions.js';

/** Who is acting on a listing, resolved once in the controller. */
export interface ListingActor {
  userId: string;
  /** Moderators (and platform admins) may pause, archive or remove any listing. */
  canModerate: boolean;
}

export function listingActor(user: User, req: Request): ListingActor {
  return {
    userId: user.id,
    canModerate: hasCommunityPermission(
      user.platformRole,
      req.membership,
      Permission.LISTINGS_MODERATE,
    ),
  };
}
