import { randomUUID } from 'node:crypto';
import { Controller, type MessageEvent, Sse } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Observable } from 'rxjs';
import type { User } from '../../generated/prisma/client.js';
import { CurrentUser } from '../../modules/auth/decorators/current-user.decorator.js';
import { RealtimeService } from './realtime.service.js';

/** Keeps proxies (Nginx, mobile networks) from closing an idle stream. */
const HEARTBEAT_MS = 25_000;

@ApiTags('realtime')
@ApiBearerAuth()
@Controller('events')
export class RealtimeController {
  constructor(private readonly realtime: RealtimeService) {}

  @Sse()
  @ApiOperation({
    summary: 'Live event stream (Server-Sent Events)',
    description:
      'Keep one open per signed-in app. Events: `message.created`, `message.deleted`, `conversation.read`, `conversation.delivered`, `conversation.created`, `notification.created`, `notifications.read`, plus `ping` every 25 s. ' +
      'Send the access token in the Authorization header (the web app reads the stream with fetch; Expo: react-native-sse). Reconnect with a fresh token when it closes.',
  })
  stream(@CurrentUser() user: User): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let unsubscribe: (() => Promise<void>) | undefined;
      let closed = false;
      const connectionId = randomUUID();
      void this.realtime.markOnline(user.id, connectionId);

      void this.realtime
        .subscribe(user.id, (event) =>
          subscriber.next({ type: event.type, data: event.data }),
        )
        .then((off) => {
          if (closed) void off();
          else unsubscribe = off;
          subscriber.next({ type: 'ready', data: { userId: user.id } });
          void this.realtime.connected(user.id);
        })
        .catch((error: unknown) => subscriber.error(error));

      const heartbeat = setInterval(() => {
        subscriber.next({ type: 'ping', data: {} });
        void this.realtime.markOnline(user.id, connectionId);
      }, HEARTBEAT_MS);

      return () => {
        closed = true;
        clearInterval(heartbeat);
        void unsubscribe?.();
        void this.realtime.markOffline(user.id, connectionId);
      };
    });
  }
}
