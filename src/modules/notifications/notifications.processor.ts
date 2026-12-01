import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { QUEUES } from '../../infra/queue/queue.constants.js';
import {
  type DeliveryJob,
  NotificationDeliveryService,
} from './notification-delivery.service.js';

/** Background worker: push + email for each queued notification. */
@Processor(QUEUES.notifications, { concurrency: 10 })
export class NotificationsProcessor extends WorkerHost {
  constructor(private readonly delivery: NotificationDeliveryService) {
    super();
  }

  process(job: Job<DeliveryJob>) {
    return this.delivery.deliver(job.data);
  }
}
