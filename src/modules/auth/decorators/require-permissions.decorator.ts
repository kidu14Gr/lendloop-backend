import { SetMetadata } from '@nestjs/common';
import type { Permission } from '../permissions.js';

export const REQUIRED_PERMISSIONS_KEY = 'auth:requiredPermissions';

/**
 * Declares the permissions a route needs (all of them). Community-scoped
 * permissions are checked against the route's `:communityId` parameter.
 *
 * @example
 * @Post('communities/:communityId/members/:id/approve')
 * @RequirePermissions(Permission.MEMBERS_APPROVE)
 */
export const RequirePermissions = (
  ...permissions: [Permission, ...Permission[]]
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);
