import { Injectable, Logger } from '@nestjs/common';

export interface SmsMessage {
  /** E.164 phone number. */
  to: string;
  body: string;
}

/**
 * Sends text messages (verification codes). `LogSmsSender` prints them in
 * development; an Ethiopian SMS gateway implements this interface later and
 * is selected with SMS_PROVIDER.
 */
export abstract class SmsSender {
  abstract send(message: SmsMessage): Promise<void>;
}

@Injectable()
export class LogSmsSender extends SmsSender {
  private readonly logger = new Logger('SMS');

  send(message: SmsMessage): Promise<void> {
    this.logger.log(`To: ${message.to} | ${message.body}`);
    return Promise.resolve();
  }
}
