import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { RequestContext } from '../../../common/context/request-context.js';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-codes.js';
import type { User } from '../../../generated/prisma/client.js';
import { UsersService } from '../../users/users.service.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import {
  AuthTokenVerifier,
  IdentityProvider,
  InvalidTokenError,
} from '../identity/identity.types.js';

/**
 * Global guard: every route needs `Authorization: Bearer <Clerk session
 * token>` unless marked @Public().
 *
 * On success it loads the local account (creating it on the very first
 * request), blocks suspended/banned/deleted accounts, and applies the user's
 * saved language when the client didn't choose one.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AuthTokenVerifier,
    private readonly identity: IdentityProvider,
    private readonly users: UsersService,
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

    const subject = await this.verify(req.get('authorization'));
    const user = await this.loadUser(subject);
    this.assertCanSignIn(user);

    req.user = user;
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

  private async verify(header: string | undefined): Promise<string> {
    const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
    if (!match) {
      throw new AppException(ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED, {
        message: 'Missing bearer token',
      });
    }
    try {
      return (await this.tokens.verify(match[1])).subject;
    } catch (error) {
      if (!(error instanceof InvalidTokenError)) throw error;
      throw new AppException(ErrorCode.UNAUTHORIZED, HttpStatus.UNAUTHORIZED, {
        message: 'Invalid or expired token',
      });
    }
  }

  /** Existing account, or create it from the provider's profile. */
  private async loadUser(subject: string): Promise<User> {
    const existing = await this.users.findByClerkId(subject);
    if (existing) return existing;

    let profile;
    try {
      profile = await this.identity.getProfile(subject);
    } catch (error) {
      this.logger.error('Could not fetch profile from identity provider', {
        subject,
        error: error instanceof Error ? error.message : String(error),
      });
      throw new AppException(
        ErrorCode.IDENTITY_PROVIDER_UNAVAILABLE,
        HttpStatus.SERVICE_UNAVAILABLE,
        { message: 'Could not create the account right now, retry shortly' },
      );
    }
    return this.users.syncIdentity(profile);
  }

  private assertCanSignIn(user: User): void {
    if (user.deletedAt) {
      throw new AppException(ErrorCode.ACCOUNT_DELETED, HttpStatus.FORBIDDEN);
    }
    if (user.status === 'SUSPENDED') {
      throw new AppException(ErrorCode.ACCOUNT_SUSPENDED, HttpStatus.FORBIDDEN);
    }
    if (user.status === 'BANNED') {
      throw new AppException(ErrorCode.ACCOUNT_BANNED, HttpStatus.FORBIDDEN);
    }
  }
}
