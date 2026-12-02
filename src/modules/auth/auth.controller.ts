import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { RequestContext } from '../../common/context/request-context.js';
import { AppException } from '../../common/errors/app.exception.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { Env } from '../../config/env.schema.js';
import type { User } from '../../generated/prisma/client.js';
import {
  clearAuthCookies,
  type CookieSettings,
  readCookie,
  REFRESH_COOKIE,
  setAuthCookies,
} from './auth.cookies.js';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  googleSchema,
  refreshSchema,
  resendSchema,
  resetPasswordSchema,
  type SignUpInput,
  signInSchema,
  signUpSchema,
  verifySchema,
} from './auth.schemas.js';
import { type AuthResult, AuthService } from './auth.service.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { Public } from './decorators/public.decorator.js';
import type { RequestMeta } from './sessions.service.js';
import { SessionsService } from './sessions.service.js';

const meta = (req: Request): RequestMeta => ({
  ip: req.ip,
  userAgent: req.get('user-agent') ?? undefined,
});
/** Mobile apps can't rely on cookies: they ask for the refresh token in the body. */
const wantsBodyToken = (req: Request) => req.get('x-auth-transport') === 'body';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  private readonly cookies: CookieSettings;

  constructor(
    private readonly auth: AuthService,
    config: ConfigService<Env, true>,
  ) {
    this.cookies = {
      domain: config.get('COOKIE_DOMAIN', { infer: true }),
      secure:
        config.get('COOKIE_SECURE', { infer: true }) ??
        config.get('NODE_ENV', { infer: true }) === 'production',
    };
  }

  @Public()
  @Post('sign-up')
  @ApiOperation({
    summary: 'Create an account with email or phone; sends a 6-digit code',
  })
  signUp(
    @Req() req: Request,
    @Body({ schema: signUpSchema }) body: SignUpInput,
  ) {
    return this.auth.signUp(body, RequestContext.locale, meta(req));
  }

  @Public()
  @Post('verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm the sign-up code and sign in' })
  async verify(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body({ schema: verifySchema }) body: z.infer<typeof verifySchema>,
  ) {
    return this.respond(
      req,
      res,
      await this.auth.verifySignUp(body.verificationId, body.code, meta(req)),
    );
  }

  @Public()
  @Post('resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a new code (60 s cooldown)' })
  resend(@Body({ schema: resendSchema }) body: z.infer<typeof resendSchema>) {
    return this.auth.resendCode(body.verificationId, RequestContext.locale);
  }

  @Public()
  @Post('sign-in')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in with email or phone and password' })
  async signIn(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body({ schema: signInSchema }) body: z.infer<typeof signInSchema>,
  ) {
    return this.respond(
      req,
      res,
      await this.auth.signIn(body.identifier, body.password, meta(req)),
    );
  }

  @Public()
  @Post('google')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign in or sign up with a Google ID token' })
  async google(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body({ schema: googleSchema }) body: z.infer<typeof googleSchema>,
  ) {
    return this.respond(
      req,
      res,
      await this.auth.signInWithGoogle(
        body.idToken,
        RequestContext.locale,
        meta(req),
      ),
    );
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'New access token from the refresh cookie (rotates it)',
  })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body({ schema: refreshSchema }) body: z.infer<typeof refreshSchema>,
  ) {
    const token = readCookie(req, REFRESH_COOKIE) ?? body.refreshToken;
    if (!token)
      throw new AppException(
        ErrorCode.SESSION_EXPIRED,
        HttpStatus.UNAUTHORIZED,
      );
    try {
      return this.respond(req, res, await this.auth.refresh(token, meta(req)));
    } catch (error) {
      clearAuthCookies(res, this.cookies);
      throw error;
    }
  }

  @Public()
  @Post('sign-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Sign out this device' })
  async signOut(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body({ schema: refreshSchema }) body: z.infer<typeof refreshSchema>,
  ): Promise<void> {
    const token = readCookie(req, REFRESH_COOKIE) ?? body.refreshToken;
    if (token) await this.auth.signOut(token);
    clearAuthCookies(res, this.cookies);
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Send a password reset code (same response whether or not the account exists)',
  })
  forgot(
    @Req() req: Request,
    @Body({ schema: forgotPasswordSchema })
    body: z.infer<typeof forgotPasswordSchema>,
  ) {
    return this.auth.forgotPassword(
      body.identifier,
      RequestContext.locale,
      meta(req),
    );
  }

  @Public()
  @Post('password/reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set a new password with the code; signs out other devices',
  })
  async reset(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body({ schema: resetPasswordSchema })
    body: z.infer<typeof resetPasswordSchema>,
  ) {
    return this.respond(
      req,
      res,
      await this.auth.resetPassword(
        body.verificationId,
        body.code,
        body.password,
        meta(req),
      ),
    );
  }

  /** Refresh token goes into the httpOnly cookie (or the body for mobile). */
  private respond(req: Request, res: Response, result: AuthResult) {
    const { refreshToken, refreshTokenExpiresAt, ...rest } = result;
    setAuthCookies(res, refreshToken, refreshTokenExpiresAt, this.cookies);
    return wantsBodyToken(req)
      ? { ...rest, refreshToken, refreshTokenExpiresAt }
      : rest;
  }
}

/** Signed-in account security: devices and password. */
@ApiTags('auth')
@ApiBearerAuth()
@Controller('me')
export class AccountSecurityController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  @Get('sessions')
  @ApiOperation({ summary: 'Signed-in devices' })
  list(@CurrentUser() user: User, @Req() req: Request) {
    return this.sessions.list(user.id, req.authSessionId);
  }

  @Delete('sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Sign out one device' })
  async revoke(
    @CurrentUser() user: User,
    @Param('sessionId', { schema: z.uuid() }) id: string,
  ): Promise<void> {
    await this.sessions.revoke(id, user.id, 'revoked_by_user');
  }

  @Post('sessions/revoke-others')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign out every other device' })
  async revokeOthers(@CurrentUser() user: User, @Req() req: Request) {
    return {
      revoked: await this.sessions.revokeAll(user.id, req.authSessionId),
    };
  }

  @Post('password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Change (or set) the password; signs out other devices',
  })
  async changePassword(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Body({ schema: changePasswordSchema })
    body: z.infer<typeof changePasswordSchema>,
  ): Promise<void> {
    await this.auth.changePassword(
      user,
      req.authSessionId ?? '',
      body.currentPassword,
      body.newPassword,
    );
  }
}
