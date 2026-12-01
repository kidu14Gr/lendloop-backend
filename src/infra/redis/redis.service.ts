import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.schema.js';

/**
 * Shared Redis client for caching, rate limiting and pub/sub.
 * (BullMQ creates its own connections in Phase 9; it needs different options.)
 */
@Injectable()
export class RedisService extends Redis implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);

  constructor(config: ConfigService<Env, true>) {
    super(config.get('REDIS_URL', { infer: true }), {
      connectionName: 'lendloop-api',
      connectTimeout: 5_000,
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
    });

    // Without a listener ioredis emits unhandled 'error' events on every
    // reconnect attempt. It keeps retrying in the background; readiness
    // reports the outage.
    this.on('error', (error: Error) => {
      this.logger.warn(`Redis connection error: ${error.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.quit().catch(() => this.disconnect());
  }
}
