import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-codes.js';
import { UsersService } from '../../users/users.service.js';
import { REQUIRED_PERMISSIONS_KEY } from '../decorators/require-permissions.decorator.js';
import {
  communityPermissionsFor,
  isPlatformPermission,
  type Permission,
  platformPermissionsFor,
} from '../permissions.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Global guard (runs after AuthGuard): enforces @RequirePermissions().
 * Routes without the decorator only need authentication.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly users: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const required = this.reflector.getAllAndOverride<Permission[] | undefined>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required?.length) return true;

    const req = context.switchToHttp().getRequest<Request>();
    const user = req.user;
    if (!user) {
      throw new Error('@RequirePermissions() used on a @Public() route');
    }

    const granted = new Set<Permission>(
      required.some((p) => !isPlatformPermission(p))
        ? await this.communityPermissions(req, user.id, user.platformRole)
        : platformPermissionsFor(user.platformRole),
    );

    const missing = required.filter((p) => !granted.has(p));
    if (missing.length) {
      throw new AppException(ErrorCode.FORBIDDEN, HttpStatus.FORBIDDEN, {
        message: 'Missing permission',
        params: { missing },
      });
    }
    return true;
  }

  private async communityPermissions(
    req: Request,
    userId: string,
    platformRole: Parameters<typeof communityPermissionsFor>[0],
  ): Promise<Permission[]> {
    const communityId = req.params.communityId;
    if (communityId === undefined) {
      throw new Error(
        `Route ${req.method} ${req.path} needs community permissions but has no :communityId parameter`,
      );
    }
    if (typeof communityId !== 'string' || !UUID.test(communityId)) {
      throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, {
        message: 'Community not found',
      });
    }

    const membership = await this.users.findMembership(userId, communityId);
    if (membership) req.membership = { communityId, ...membership };

    if (platformRole !== 'SUPER_ADMIN' && membership?.status !== 'ACTIVE') {
      throw new AppException(
        ErrorCode.NOT_COMMUNITY_MEMBER,
        HttpStatus.FORBIDDEN,
        { params: { membershipStatus: membership?.status ?? null } },
      );
    }
    return communityPermissionsFor(platformRole, membership);
  }
}
