import { verifyWebhook } from '@clerk/backend/webhooks';
import {
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { AppException } from '../../../common/errors/app.exception.js';
import { ErrorCode } from '../../../common/errors/error-codes.js';
import type { Env } from '../../../config/env.schema.js';
import { Public } from '../decorators/public.decorator.js';
import { ClerkWebhookService } from './clerk-webhook.service.js';

/**
 * Receives Clerk webhooks (configure in Clerk → Webhooks):
 * URL `https://<api>/api/v1/webhooks/clerk`, events `user.created`,
 * `user.updated`, `user.deleted`. Authenticated by signature, not by token.
 */
@ApiExcludeController()
@Public()
@Controller('webhooks')
export class ClerkWebhookController {
  private readonly signingSecret: string;

  constructor(
    private readonly webhooks: ClerkWebhookService,
    config: ConfigService<Env, true>,
  ) {
    this.signingSecret = config.get('CLERK_WEBHOOK_SIGNING_SECRET', {
      infer: true,
    });
  }

  @Post('clerk')
  @HttpCode(HttpStatus.NO_CONTENT)
  async receive(@Req() req: RawBodyRequest<Request>): Promise<void> {
    await this.webhooks.handle(await this.verify(req));
  }

  /** Checks the signature over the exact bytes received (hence the raw body). */
  private async verify(req: RawBodyRequest<Request>) {
    if (!req.rawBody) throw this.invalid();

    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers.set(name, value);
    }
    const request = new Request(`http://localhost${req.originalUrl}`, {
      method: 'POST',
      headers,
      body: new Uint8Array(req.rawBody),
    });

    try {
      return await verifyWebhook(request, {
        signingSecret: this.signingSecret,
      });
    } catch {
      throw this.invalid();
    }
  }

  private invalid(): AppException {
    return new AppException(
      ErrorCode.WEBHOOK_SIGNATURE_INVALID,
      HttpStatus.BAD_REQUEST,
      { message: 'Invalid webhook signature' },
    );
  }
}
