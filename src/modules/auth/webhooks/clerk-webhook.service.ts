import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception.js';
import { UsersService } from '../../users/users.service.js';
import { profileFromClerkUserJson } from '../identity/clerk-user.mapper.js';

/** A verified Clerk webhook event (Svix / Standard Webhooks envelope). */
export interface ClerkWebhookEvent {
  type: string;
  data: unknown;
}

/**
 * Keeps local accounts in sync with Clerk. Every handler is idempotent:
 * Clerk retries failed deliveries and may deliver events out of order.
 */
@Injectable()
export class ClerkWebhookService {
  private readonly logger = new Logger(ClerkWebhookService.name);

  constructor(private readonly users: UsersService) {}

  async handle(event: ClerkWebhookEvent): Promise<void> {
    switch (event.type) {
      case 'user.created':
      case 'user.updated':
        return this.syncUser(event.data);
      case 'user.deleted': {
        const id = (event.data as { id?: unknown } | null)?.id;
        if (typeof id === 'string') await this.users.anonymizeByClerkId(id);
        return;
      }
      default:
        this.logger.debug('Ignoring Clerk webhook event', { type: event.type });
    }
  }

  private async syncUser(data: unknown): Promise<void> {
    try {
      await this.users.syncIdentity(profileFromClerkUserJson(data));
    } catch (error) {
      // A business-rule rejection (no contact, conflict) won't succeed on
      // retry: log it for an admin and acknowledge, so Clerk stops retrying.
      if (error instanceof AppException && error.getStatus() < 500) {
        this.logger.warn('Clerk user not synced', {
          code: error.code,
          clerkId: (data as { id?: unknown } | null)?.id,
        });
        return;
      }
      throw error;
    }
  }
}
