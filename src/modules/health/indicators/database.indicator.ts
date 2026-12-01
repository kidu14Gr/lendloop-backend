import { Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { PrismaService } from '../../../infra/prisma/prisma.service.js';

@Injectable()
export class DatabaseHealthIndicator {
  constructor(
    private readonly health: HealthIndicatorService,
    private readonly prisma: PrismaService,
  ) {}

  /** Round-trips `SELECT 1` through the connection pool. */
  check(key = 'database') {
    return this.health
      .check(key)
      .attempt(() => this.prisma.$queryRaw`SELECT 1`)
      .withTimeout('2s');
  }
}
