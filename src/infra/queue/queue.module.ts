import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema.js';
import { QUEUES } from './queue.constants.js';

/** REDIS_URL → BullMQ connection options (BullMQ needs its own connections). */
function connectionFrom(url: string) {
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    username: parsed.username || undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: parsed.pathname.length > 1 ? Number(parsed.pathname.slice(1)) : 0,
    ...(parsed.protocol === 'rediss:' && { tls: {} }),
    // Required by BullMQ workers: commands wait for Redis instead of failing.
    maxRetriesPerRequest: null,
  };
}

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        connection: connectionFrom(config.get('REDIS_URL', { infer: true })),
        // Separate keys per environment, so tests never pick up dev jobs.
        prefix: `lendloop:${config.get('NODE_ENV', { infer: true })}`,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 10_000 },
          removeOnComplete: 1000,
          removeOnFail: 5000,
        },
      }),
    }),
    BullModule.registerQueue(
      { name: QUEUES.notifications },
      { name: QUEUES.maintenance },
    ),
  ],
  exports: [BullModule],
})
export class QueueModule {}
