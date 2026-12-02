import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter.js';
import { RequestContextMiddleware } from './common/middleware/request-context.middleware.js';
import { createValidationPipe } from './common/pipes/validation.pipe.js';
import { validateEnv } from './config/env.schema.js';
import { PrismaModule } from './infra/prisma/prisma.module.js';
import { RateLimitModule } from './infra/rate-limit/rate-limit.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { QueueModule } from './infra/queue/queue.module.js';
import { RealtimeModule } from './infra/realtime/realtime.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { StorageModule } from './infra/storage/storage.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { CommunitiesModule } from './modules/communities/communities.module.js';
import { ListingsModule } from './modules/listings/listings.module.js';
import { LoansModule } from './modules/loans/loans.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { ReviewsModule } from './modules/reviews/reviews.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { ShareBoardModule } from './modules/share-board/share-board.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { UsersModule } from './modules/users/users.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),

    // ── Infrastructure ──
    PrismaModule,
    RedisModule,
    RateLimitModule,
    StorageModule,
    RealtimeModule,
    QueueModule,

    // ── Feature modules ──
    AuthModule, // global guards: every route needs an access token unless @Public()
    AuditModule,
    HealthModule,
    UsersModule,
    CommunitiesModule,
    CatalogModule,
    ListingsModule,
    LoansModule,
    PaymentsModule,
    ReviewsModule,
    ChatModule,
    ShareBoardModule,
    NotificationsModule,
    ReportsModule,
    AdminModule,
    JobsModule,
  ],
  providers: [
    // Registered as providers (not in main.ts) so e2e tests get the exact same behavior.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_PIPE, useFactory: createValidationPipe },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('{*path}');
  }
}
