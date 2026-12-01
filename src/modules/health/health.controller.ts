import { Controller, Get, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  MemoryHealthIndicator,
} from '@nestjs/terminus';

/** Heap ceiling before the instance reports itself not ready. */
const HEAP_LIMIT_BYTES = 512 * 1024 * 1024;

/**
 * Probe endpoints for Docker, Nginx and uptime monitors. Served outside the
 * `/api/v1` prefix at `/health/*` and never require authentication.
 */
@ApiTags('health')
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly memory: MemoryHealthIndicator,
  ) {}

  /** Liveness: the process is up and the event loop responds. No dependency checks. */
  @Get('live')
  @HealthCheck()
  @ApiOperation({ summary: 'Liveness probe' })
  live() {
    return this.health.check([]);
  }

  /**
   * Readiness: the instance can serve traffic. Database and Redis checks are
   * added here in Phase 2 when those clients are introduced.
   */
  @Get('ready')
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness probe' })
  ready() {
    return this.health.check([
      () => this.memory.checkHeap('memory_heap', HEAP_LIMIT_BYTES),
    ]);
  }
}
