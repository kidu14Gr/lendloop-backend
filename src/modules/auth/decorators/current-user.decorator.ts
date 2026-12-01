import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { User } from '../../../generated/prisma/client.js';

/** The authenticated user (set by AuthGuard). Not usable on @Public() routes. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): User => {
    const user = context.switchToHttp().getRequest<Request>().user;
    if (!user) {
      throw new Error('@CurrentUser() used on a route without authentication');
    }
    return user;
  },
);
