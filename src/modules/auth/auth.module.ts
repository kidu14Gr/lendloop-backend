import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { UsersModule } from '../users/users.module.js';
import { AuthGuard } from './guards/auth.guard.js';
import { PermissionsGuard } from './guards/permissions.guard.js';
import {
  ClerkIdentityProvider,
  ClerkTokenVerifier,
} from './identity/clerk.identity.js';
import {
  AuthTokenVerifier,
  IdentityProvider,
} from './identity/identity.types.js';
import { ClerkWebhookController } from './webhooks/clerk-webhook.controller.js';
import { ClerkWebhookService } from './webhooks/clerk-webhook.service.js';

@Module({
  imports: [UsersModule],
  controllers: [ClerkWebhookController],
  providers: [
    { provide: AuthTokenVerifier, useClass: ClerkTokenVerifier },
    { provide: IdentityProvider, useClass: ClerkIdentityProvider },
    ClerkWebhookService,
    // Global guards run in this order: authenticate, then authorize.
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AuthModule {}
