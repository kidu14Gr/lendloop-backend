import { RequestMethod, VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { httpLoggerMiddleware } from './common/middleware/http-logger.middleware.js';
import {
  REQUEST_ID_HEADER,
  requestIdMiddleware,
} from './common/middleware/request-id.middleware.js';
import type { Env } from './config/env.schema.js';

export const API_PREFIX = 'api';
export const DOCS_PATH = 'docs';
const JSON_BODY_LIMIT = '1mb';

type AppEnv = Pick<Env, 'CORS_ORIGINS' | 'TRUST_PROXY' | 'SWAGGER_ENABLED'>;

/**
 * HTTP-level configuration shared by `main.ts` and the e2e tests, so tests
 * exercise exactly what production runs. Order matters: middleware added
 * here runs before Nest's body parsing, guards and handlers.
 */
export function configureApp(app: NestExpressApplication, env: AppEnv): void {
  app.set('trust proxy', env.TRUST_PROXY);

  // 1. Correlation id + access log first, so every response (even parse errors) has both.
  app.use(requestIdMiddleware);
  app.use(httpLoggerMiddleware);

  // 2. Security headers (helmet-equivalent, built into Nest 12) and CORS allow-list.
  app.useSecurityHeaders();
  app.enableCors({
    origin: env.CORS_ORIGINS.length > 0 ? env.CORS_ORIGINS : false,
    credentials: true,
    exposedHeaders: [REQUEST_ID_HEADER],
    maxAge: 600,
  });

  // 3. Bounded request bodies.
  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: JSON_BODY_LIMIT, extended: true });

  // 4. Routing: /api/v1/... for features; /health/* stays unprefixed for probes.
  app.setGlobalPrefix(API_PREFIX, {
    exclude: [
      { path: 'health/live', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  // 5. Graceful shutdown: close DB pools, finish jobs on SIGTERM (Docker stop).
  app.enableShutdownHooks();

  if (env.SWAGGER_ENABLED) setupSwagger(app);
}

function setupSwagger(app: NestExpressApplication): void {
  const config = new DocumentBuilder()
    .setTitle('LendLoop API')
    .setDescription(
      'Neighborhood tool rental and household sharing platform. ' +
        'Errors always use the ErrorResponse shape with a stable `code`.',
    )
    .setVersion('1')
    .addBearerAuth()
    .build();

  SwaggerModule.setup(
    DOCS_PATH,
    app,
    () => SwaggerModule.createDocument(app, config),
    {
      jsonDocumentUrl: `${DOCS_PATH}/openapi.json`,
    },
  );
}
