import { InjectQueue } from '@nestjs/bullmq';
import { Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { Env } from '../config/env.schema.js';
import { QUEUES } from '../infra/queue/queue.constants.js';
import { LoansModule } from '../modules/loans/loans.module.js';
import { ShareBoardModule } from '../modules/share-board/share-board.module.js';
import {
  MAINTENANCE_JOBS,
  MaintenanceProcessor,
} from './maintenance.processor.js';

@Module({
  imports: [LoansModule, ShareBoardModule],
  providers: [MaintenanceProcessor],
})
export class JobsModule implements OnApplicationBootstrap {
  private readonly logger = new Logger(JobsModule.name);

  constructor(
    @InjectQueue(QUEUES.maintenance) private readonly queue: Queue,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Registers (or updates) the repeating schedules. Idempotent across restarts and instances. */
  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.get('JOBS_ENABLED', { infer: true })) return;
    for (const [name, { everyMs }] of Object.entries(MAINTENANCE_JOBS)) {
      await this.queue.upsertJobScheduler(name, { every: everyMs }, { name });
    }
    this.logger.log(
      `Scheduled ${Object.keys(MAINTENANCE_JOBS).length} maintenance jobs`,
    );
  }
}
