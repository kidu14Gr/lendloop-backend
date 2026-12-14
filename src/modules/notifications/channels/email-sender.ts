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

/** Splits `Name <email@x>` (or a bare address) into its parts. */
export function parseSender(from: string): { name?: string; email: string } {
  const match = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from);
  if (match) return { name: match[1] || undefined, email: match[2]! };
  return { email: from.trim() };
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

/**
 * Production without a domain of your own: Brevo's HTTP API (https://brevo.com).
 * EMAIL_FROM must be a sender address verified in Brevo (e.g. your Gmail).
 */
@Injectable()
export class BrevoEmailSender extends EmailSender {
  private readonly sender: { name?: string; email: string };
  private readonly apiKey: string;

  constructor(config: ConfigService<Env, true>) {
    super();
    this.sender = parseSender(config.get('EMAIL_FROM', { infer: true }));
    this.apiKey = config.get('BREVO_API_KEY', { infer: true }) ?? '';
  }

  async send(message: EmailMessage): Promise<void> {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': this.apiKey,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sender: this.sender,
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        htmlContent: message.html,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok)
      throw new Error(`Brevo failed with HTTP ${response.status}`);
  }
}

/**
 * EMAIL_LOG_COPY=true: also writes every email to the log before sending it,
 * so codes stay readable while a real provider is being set up. The log then
 * holds verification codes — turn it off once delivery works.
 */
export class CopyToLogEmailSender extends EmailSender {
  private readonly log = new LogEmailSender();

  constructor(private readonly inner: EmailSender) {
    super();
  }

  async send(message: EmailMessage): Promise<void> {
    await this.log.send(message);
    await this.inner.send(message);
  }
}
