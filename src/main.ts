import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  ExpressAdapter,
  type NestExpressApplication,
} from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp, DOCS_PATH } from './app.setup.js';
import type { Env } from './config/env.schema.js';
import { createLogger } from './infra/logger/create-logger.js';

async function bootstrap(): Promise<void> {
  // Adapter pinned explicitly: Nest 13 changes the default adapter.
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    new ExpressAdapter(),
    {
      bufferLogs: true,
      // Keep the exact request bytes for webhook signature checks (Clerk).
      rawBody: true,
    },
  );

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const nodeEnv = config.get('NODE_ENV', { infer: true });
  const port = config.get('PORT', { infer: true });
  const swaggerEnabled = config.get('SWAGGER_ENABLED', { infer: true });

  app.useLogger(
    createLogger({
      json: nodeEnv === 'production',
      level: config.get('LOG_LEVEL', { infer: true }),
    }),
  );

  configureApp(app, {
    CORS_ORIGINS: config.get('CORS_ORIGINS', { infer: true }),
    TRUST_PROXY: config.get('TRUST_PROXY', { infer: true }),
    SWAGGER_ENABLED: swaggerEnabled,
  });

  await app.listen(port, '0.0.0.0');

  const logger = new Logger('Bootstrap');
  logger.log(`LendLoop API listening on port ${port} (${nodeEnv})`);
  if (swaggerEnabled)
    logger.log(`API docs at http://localhost:${port}/${DOCS_PATH}`);
}

await bootstrap();
