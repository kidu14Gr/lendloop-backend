import type { ModuleMetadata } from '@nestjs/common';
import {
  ExpressAdapter,
  type NestExpressApplication,
} from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import {
  AuthTokenVerifier,
  IdentityProvider,
} from '../../src/modules/auth/identity/identity.types.js';
import { ObjectStorage } from '../../src/infra/storage/object-storage.js';
import { fakeIdentityProvider, fakeTokenVerifier } from './fake-auth.js';
import { EmailSender } from '../../src/modules/notifications/channels/email-sender.js';
import { PushGateway } from '../../src/modules/notifications/channels/push-gateway.js';
import { NotificationDeliveryService } from '../../src/modules/notifications/notification-delivery.service.js';
import { NotificationDispatcher } from '../../src/modules/notifications/notifications.service.js';
import { fakeEmail, fakePush, InlineDispatcher } from './fake-notifications.js';
import { fakeStorage } from './fake-storage.js';

/**
 * Boots the real AppModule with the same HTTP setup as production
 * (`configureApp`). Extra controllers/providers can be mounted for tests.
 * Clerk, object storage, push and email are replaced by fakes; notifications
 * are delivered inline instead of through the queue.
 */
export async function createTestApp(
  extra: Pick<ModuleMetadata, 'controllers' | 'providers'> = {},
): Promise<NestExpressApplication> {
  // Never call Clerk from tests: tokens and profiles come from fakes.
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: extra.controllers ?? [],
    providers: extra.providers ?? [],
  })
    .overrideProvider(AuthTokenVerifier)
    .useValue(fakeTokenVerifier)
    .overrideProvider(IdentityProvider)
    .useValue(fakeIdentityProvider)
    .overrideProvider(ObjectStorage)
    .useValue(fakeStorage)
    .overrideProvider(PushGateway)
    .useValue(fakePush)
    .overrideProvider(EmailSender)
    .useValue(fakeEmail)
    .overrideProvider(NotificationDispatcher)
    .useFactory({
      factory: (delivery: NotificationDeliveryService) =>
        new InlineDispatcher(delivery),
      inject: [NotificationDeliveryService],
    })
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>(
    new ExpressAdapter(),
    {
      logger: false,
      rawBody: true,
    },
  );
  configureApp(app, {
    CORS_ORIGINS: ['http://web.test'],
    TRUST_PROXY: false,
    SWAGGER_ENABLED: true,
  });
  await app.init();
  return app;
}
