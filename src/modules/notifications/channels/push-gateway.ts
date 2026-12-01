import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sendNotification, setVapidDetails } from 'web-push';
import type { Env } from '../../../config/env.schema.js';
import type { DevicePlatform } from '../../../generated/prisma/client.js';

export interface PushTarget {
  id: string;
  platform: DevicePlatform;
  /** Expo push token, or the Web Push endpoint. */
  token: string;
  webPushKeys: { p256dh: string; auth: string } | null;
}

export interface PushMessage {
  title: string;
  body: string;
  /** Full URL the notification opens. */
  url: string;
  data: Record<string, string>;
}

/** Sends to browsers (Web Push) and phones (Expo). Returns device ids to forget. */
export abstract class PushGateway {
  abstract readonly webPushPublicKey: string | null;
  abstract send(
    targets: PushTarget[],
    message: PushMessage,
  ): Promise<{ invalidIds: string[] }>;
}

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_BATCH = 100;

interface ExpoTicket {
  status: 'ok' | 'error';
  details?: { error?: string };
}

/**
 * Browser push uses the standard Web Push protocol with our VAPID keys (no
 * Firebase). Mobile push goes through Expo, which forwards to Apple/Google.
 */
@Injectable()
export class WebAndExpoPushGateway extends PushGateway {
  private readonly logger = new Logger(WebAndExpoPushGateway.name);
  readonly webPushPublicKey: string | null;
  private readonly expoAccessToken?: string;

  constructor(config: ConfigService<Env, true>) {
    super();
    const publicKey = config.get('WEB_PUSH_PUBLIC_KEY', { infer: true });
    const privateKey = config.get('WEB_PUSH_PRIVATE_KEY', { infer: true });
    this.webPushPublicKey = publicKey ?? null;
    if (publicKey && privateKey) {
      setVapidDetails(
        config.get('WEB_PUSH_SUBJECT', { infer: true }),
        publicKey,
        privateKey,
      );
    }
    this.expoAccessToken = config.get('EXPO_ACCESS_TOKEN', { infer: true });
  }

  async send(
    targets: PushTarget[],
    message: PushMessage,
  ): Promise<{ invalidIds: string[] }> {
    const web = targets.filter((t) => t.platform === 'WEB');
    const mobile = targets.filter((t) => t.platform !== 'WEB');
    const invalid = await Promise.all([
      this.sendWeb(web, message),
      this.sendExpo(mobile, message),
    ]);
    return { invalidIds: invalid.flat() };
  }

  private async sendWeb(
    targets: PushTarget[],
    message: PushMessage,
  ): Promise<string[]> {
    if (!targets.length) return [];
    if (!this.webPushPublicKey) {
      this.logger.debug('Web push skipped: VAPID keys not configured');
      return [];
    }
    const payload = JSON.stringify(message);
    const results = await Promise.all(
      targets.map(async (target) => {
        if (!target.webPushKeys) return target.id;
        try {
          await sendNotification(
            { endpoint: target.token, keys: target.webPushKeys },
            payload,
            { TTL: 60 * 60 * 24, urgency: 'normal' },
          );
          return null;
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          // 404/410: the browser unsubscribed or the subscription expired.
          if (status === 404 || status === 410) return target.id;
          this.logger.warn('Web push failed', {
            status,
            error: (error as Error).message,
          });
          return null;
        }
      }),
    );
    return results.filter((id): id is string => id !== null);
  }

  private async sendExpo(
    targets: PushTarget[],
    message: PushMessage,
  ): Promise<string[]> {
    const invalid: string[] = [];
    for (let i = 0; i < targets.length; i += EXPO_BATCH) {
      const batch = targets.slice(i, i + EXPO_BATCH);
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(this.expoAccessToken && {
            Authorization: `Bearer ${this.expoAccessToken}`,
          }),
        },
        body: JSON.stringify(
          batch.map((t) => ({
            to: t.token,
            title: message.title,
            body: message.body,
            sound: 'default',
            data: { ...message.data, url: message.url },
          })),
        ),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok)
        throw new Error(`Expo push failed with HTTP ${response.status}`);
      const { data } = (await response.json()) as { data: ExpoTicket[] };
      data.forEach((ticket, index) => {
        if (ticket.details?.error === 'DeviceNotRegistered')
          invalid.push(batch[index].id);
      });
    }
    return invalid;
  }
}
