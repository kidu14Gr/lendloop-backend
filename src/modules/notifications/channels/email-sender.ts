import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../../config/env.schema.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export abstract class EmailSender {
  abstract send(message: EmailMessage): Promise<void>;
}

/** Development: writes emails to the log instead of sending them. */
@Injectable()
export class LogEmailSender extends EmailSender {
  private readonly logger = new Logger('Email');

  send(message: EmailMessage): Promise<void> {
    this.logger.log(`To: ${message.to} | ${message.subject}\n${message.text}`);
    return Promise.resolve();
  }
}

/** Production: Resend's HTTP API (https://resend.com). */
@Injectable()
export class ResendEmailSender extends EmailSender {
  private readonly from: string;
  private readonly apiKey: string;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.from = config.get('EMAIL_FROM', { infer: true });
    this.apiKey = config.get('RESEND_API_KEY', { infer: true }) ?? '';
  }

  async send(message: EmailMessage): Promise<void> {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from: this.from, ...message }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok)
      throw new Error(`Resend failed with HTTP ${response.status}`);
  }
}
