import {
  type EmailMessage,
  EmailSender,
} from '../../src/modules/notifications/channels/email-sender.js';
import {
  PushGateway,
  type PushMessage,
  type PushTarget,
} from '../../src/modules/notifications/channels/push-gateway.js';
import type {
  DeliveryJob,
  NotificationDeliveryService,
} from '../../src/modules/notifications/notification-delivery.service.js';
import { NotificationDispatcher } from '../../src/modules/notifications/notifications.service.js';

/** Records pushes instead of sending; tokens in `invalidTokens` act unsubscribed. */
class FakePushGateway extends PushGateway {
  readonly webPushPublicKey = null;
  readonly sent: { target: PushTarget; message: PushMessage }[] = [];
  readonly invalidTokens = new Set<string>();

  send(
    targets: PushTarget[],
    message: PushMessage,
  ): Promise<{ invalidIds: string[] }> {
    const invalidIds: string[] = [];
    for (const target of targets) {
      if (this.invalidTokens.has(target.token)) invalidIds.push(target.id);
      else this.sent.push({ target, message });
    }
    return Promise.resolve({ invalidIds });
  }

  reset(): void {
    this.sent.length = 0;
    this.invalidTokens.clear();
  }
}

class FakeEmailSender extends EmailSender {
  readonly sent: EmailMessage[] = [];

  send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

/** Delivers immediately instead of queueing, so tests can assert right away. */
export class InlineDispatcher extends NotificationDispatcher {
  constructor(private readonly delivery: NotificationDeliveryService) {
    super();
  }

  async dispatch(jobs: DeliveryJob[]): Promise<void> {
    for (const job of jobs) await this.delivery.deliver(job);
  }
}

export const fakePush = new FakePushGateway();
export const fakeEmail = new FakeEmailSender();
