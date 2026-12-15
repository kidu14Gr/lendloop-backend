import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { RedisService } from '../redis/redis.service.js';

/** An event pushed to a user's open apps (chat messages, read receipts, notifications…). */
export interface RealtimeEvent {
  type: string;
  data: Record<string, unknown>;
}

type Listener = (event: RealtimeEvent) => void;

const channelFor = (userId: string) => `rt:user:${userId}`;
const presenceKey = (userId: string) => `rt:online:${userId}`;
/** A stream counts as open this long after its last heartbeat. */
const PRESENCE_TTL_MS = 60_000;

/**
 * Per-user event fan-out over Redis pub/sub, so it works with any number of
 * API instances: whichever instance handles a request publishes; the
 * instance holding the user's open stream (SSE) delivers.
 *
 * One subscriber connection per process, shared by all local streams.
 */
@Injectable()
export class RealtimeService implements OnModuleDestroy {
  private readonly logger = new Logger(RealtimeService.name);
  private subscriber?: Redis;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly connectHooks: ((userId: string) => Promise<void>)[] = [];

  constructor(private readonly redis: RedisService) {}

  /** Delivers `event` to every open stream of each user. Never throws. */
  async publish(userIds: string[], event: RealtimeEvent): Promise<void> {
    const payload = JSON.stringify(event);
    await Promise.all(
      [...new Set(userIds)].map((id) =>
        this.redis.publish(channelFor(id), payload).catch((error: unknown) =>
          this.logger.warn('Realtime publish failed', {
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      ),
    );
  }

  /** Starts receiving a user's events; returns the unsubscribe function. */
  async subscribe(
    userId: string,
    listener: Listener,
  ): Promise<() => Promise<void>> {
    const channel = channelFor(userId);
    const subscriber = this.getSubscriber();
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      await subscriber.subscribe(channel);
    }
    set.add(listener);

    return async () => {
      const current = this.listeners.get(channel);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(channel);
        await subscriber.unsubscribe(channel).catch(() => undefined);
      }
    };
  }

  /** Runs `hook` whenever one of a user's apps opens its event stream. */
  onConnect(hook: (userId: string) => Promise<void>): void {
    this.connectHooks.push(hook);
  }

  /** Called by the stream endpoint once a stream is live. Never throws. */
  async connected(userId: string): Promise<void> {
    await Promise.all(
      this.connectHooks.map((hook) =>
        hook(userId).catch((error: unknown) =>
          this.logger.warn('Realtime connect hook failed', {
            error: error instanceof Error ? error.message : String(error),
          }),
        ),
      ),
    );
  }

  // ── Presence: is the user looking at the app right now? ──
  // A hash of connectionId → expiry, refreshed by each stream's heartbeat,
  // so it works across instances and survives crashed connections.

  async markOnline(userId: string, connectionId: string): Promise<void> {
    const key = presenceKey(userId);
    await this.redis
      .multi()
      .hset(key, connectionId, String(Date.now() + PRESENCE_TTL_MS))
      .pexpire(key, PRESENCE_TTL_MS * 2)
      .exec()
      .catch(() => undefined);
  }

  async markOffline(userId: string, connectionId: string): Promise<void> {
    await this.redis
      .hdel(presenceKey(userId), connectionId)
      .catch(() => undefined);
  }

  /** True if the user has an open, live event stream on any instance. */
  async isOnline(userId: string): Promise<boolean> {
    const connections = await this.redis
      .hgetall(presenceKey(userId))
      .catch(() => ({}));
    const now = Date.now();
    return Object.values(connections).some((expiry) => Number(expiry) > now);
  }

  async onModuleDestroy(): Promise<void> {
    await this.subscriber?.quit().catch(() => this.subscriber?.disconnect());
  }

  private getSubscriber(): Redis {
    if (!this.subscriber) {
      // A connection in subscribe mode can't run other commands: use its own.
      this.subscriber = this.redis.duplicate({
        connectionName: 'lendloop-api-sub',
      });
      this.subscriber.on('error', (error: Error) =>
        this.logger.warn(`Realtime subscriber error: ${error.message}`),
      );
      this.subscriber.on('message', (channel: string, message: string) => {
        const set = this.listeners.get(channel);
        if (!set) return;
        try {
          const event = JSON.parse(message) as RealtimeEvent;
          for (const listener of set) listener(event);
        } catch {
          this.logger.warn('Dropped malformed realtime message');
        }
      });
    }
    return this.subscriber;
  }
}
