import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  MemoryHealthIndicator,
} from '@nestjs/terminus';
import { Public } from '../auth/decorators/public.decorator.js';
import { DatabaseHealthIndicator } from './indicators/database.indicator.js';
import { RedisHealthIndicator } from './indicators/redis.indicator.js';

/** Heap ceiling before the instance reports itself not ready. */
const HEAP_LIMIT_BYTES = 512 * 1024 * 1024;

/**
 * Probe endpoints for Docker, Nginx and uptime monitors. Served outside the
 * `/api/v1` prefix at `/health/*` and never require authentication.
 */
@ApiTags('health')
@Public()
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly memory: MemoryHealthIndicator,
    private readonly database: DatabaseHealthIndicator,
    private readonly redis: RedisHealthIndicator,
  ) {}

  /**
   * Liveness: the process is up and the event loop responds. Deliberately
   * checks no dependencies, so a database outage never makes Docker restart
   * healthy API containers.
   */
  @Get('live')
  @HealthCheck()
  @ApiOperation({ summary: 'Liveness probe (process only)' })
  live() {
    return this.health.check([]);
  }

  /** Readiness: the instance can serve traffic (database, Redis, memory). 503 if any is down. */
  @Get('ready')
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness probe (database, Redis, memory)' })
  ready() {
    return this.health.check([
      () => this.database.check(),
      () => this.redis.check(),
      () => this.memory.checkHeap('memory_heap', HEAP_LIMIT_BYTES),
    ]);
  }
}
