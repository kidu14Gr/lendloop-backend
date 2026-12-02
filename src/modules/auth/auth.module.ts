import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { UsersModule } from '../users/users.module.js';
import {
  AccountSecurityController,
  AuthController,
} from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { GoogleVerifier, JoseGoogleVerifier } from './google-verifier.js';
import { AuthGuard } from './guards/auth.guard.js';
import { PermissionsGuard } from './guards/permissions.guard.js';
import { PasswordService } from './password.service.js';
import { SessionsService } from './sessions.service.js';
import { TokenService } from './token.service.js';
import { VerificationService } from './verification.service.js';

/** LendLoop's own authentication + the global auth/permission guards. */
@Module({
  imports: [UsersModule],
  controllers: [AuthController, AccountSecurityController],
  providers: [
    AuthService,
    PasswordService,
    TokenService,
    SessionsService,
    VerificationService,
    { provide: GoogleVerifier, useClass: JoseGoogleVerifier },
    // Global guards run in this order: authenticate, then authorize.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [TokenService, SessionsService],
})
export class AuthModule {}
