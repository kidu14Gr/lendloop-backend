import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { QUEUES } from '../infra/queue/queue.constants.js';
import { LoansService } from '../modules/loans/loans.service.js';
import { NotificationsService } from '../modules/notifications/notifications.service.js';
import { ShareBoardService } from '../modules/share-board/share-board.service.js';

export const MAINTENANCE_JOBS = {
  'loans.mark-overdue': { everyMs: 15 * 60_000 },
  'loans.return-reminders': { everyMs: 30 * 60_000 },
  'loans.expire-requests': { everyMs: 60 * 60_000 },
  'share.expire-posts': { everyMs: 60 * 60_000 },
  'notifications.cleanup': { everyMs: 24 * 60 * 60_000 },
} as const;

export type MaintenanceJob = keyof typeof MAINTENANCE_JOBS;

/**
 * Scheduled housekeeping. BullMQ job schedulers make sure each run happens
 * once across all API instances; every task is also safe to run twice.
 */
@Processor(QUEUES.maintenance, { concurrency: 1 })
export class MaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(
    private readonly loans: LoansService,
    private readonly shareBoard: ShareBoardService,
    private readonly notifications: NotificationsService,
  ) {
    super();
  }

  async process(job: Job): Promise<number> {
    const changed = await this.run(job.name as MaintenanceJob);
    if (changed) this.logger.log(`${job.name}: ${changed} updated`);
    return changed;
  }

  run(name: MaintenanceJob): Promise<number> {
    switch (name) {
      case 'loans.mark-overdue':
        return this.loans.markOverdue();
      case 'loans.return-reminders':
        return this.loans.sendReturnReminders();
      case 'loans.expire-requests':
        return this.loans.expireStaleRequests();
      case 'share.expire-posts':
        return this.shareBoard.expireDue();
      case 'notifications.cleanup':
        return this.notifications.cleanup();
    }
  }
}
