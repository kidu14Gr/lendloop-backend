import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../../config/env.schema.js';
import { PrismaClient } from '../../generated/prisma/client.js';

/** Fail fast instead of hanging when the database is unreachable (pg defaults to no timeout). */
const CONNECTION_TIMEOUT_MS = 5_000;
/** Kill runaway queries; long-running work belongs in background jobs. */
const STATEMENT_TIMEOUT_MS = 15_000;
const IDLE_TIMEOUT_MS = 30_000;

/**
 * The single Prisma client for the app (one connection pool per process).
 * Inject it in services only — controllers never talk to the database.
 */
@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor(config: ConfigService<Env, true>) {
    super({
      adapter: new PrismaPg({
        connectionString: config.get('DATABASE_URL', { infer: true }),
        max: config.get('DB_POOL_MAX', { infer: true }),
        connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
        idleTimeoutMillis: IDLE_TIMEOUT_MS,
        statement_timeout: STATEMENT_TIMEOUT_MS,
        application_name: 'lendloop-api',
      }),
    });
  }

  /** Connect at boot so a misconfigured database fails the deploy, not the first request. */
  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log('Database connected');
  }

  /** Release pool connections on graceful shutdown (SIGTERM). */
  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
