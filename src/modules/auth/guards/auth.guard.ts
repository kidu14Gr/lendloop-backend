import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { RequestContext } from '../../../common/context/request-context.js';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-codes.js';
import { UsersService } from '../../users/users.service.js';
import { AuthService } from '../auth.service.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { SessionsService } from '../sessions.service.js';
import { InvalidTokenError, TokenService } from '../token.service.js';

/**
 * Global guard: every route needs `Authorization: Bearer <access token>`
 * unless marked @Public(). The token must be valid AND its session still
 * active, so signing out or revoking a device takes effect immediately.
 * Applies the user's saved language when the client didn't choose one.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly sessions: SessionsService,
    private readonly users: UsersService,
    private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(
      IS_PUBLIC_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const match = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '');
    if (!match) throw this.unauthorized('Missing bearer token');

    let claims;
    try {
      claims = await this.tokens.verify(match[1]!);
    } catch (error) {
      if (error instanceof InvalidTokenError)
        throw this.unauthorized('Invalid or expired token');
      throw error;
    }
    if (!(await this.sessions.isActive(claims.sessionId, claims.userId))) {
      throw new AppException(
        ErrorCode.SESSION_EXPIRED,
        HttpStatus.UNAUTHORIZED,
      );
    }
    const user = await this.users.findById(claims.userId);
    if (!user) throw this.unauthorized('Unknown user');
    this.auth.assertCanSignIn(user);

    req.user = user;
    req.authSessionId = claims.sessionId;
    const store = RequestContext.get();
    if (store) {
      store.userId = user.id;
      if (!store.localeExplicit) {
        store.locale = user.locale;
        res.setHeader('Content-Language', user.locale);
      }
    }
    this.users.touchLastSeen(user);
    return true;
  }

  private unauthorized(message: string): AppException {
    return new AppException(ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED, {
      message,
    });
  }
}
