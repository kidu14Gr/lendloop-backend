import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../../config/env.schema.js';
import {
  BrevoEmailSender,
  CopyToLogEmailSender,
  type EmailMessage,
  EmailSender,
  parseSender,
} from './email-sender.js';

const message: EmailMessage = {
  to: 'neighbor@example.com',
  subject: 'Your code',
  text: 'Code: 123456',
  html: '<p>Code: 123456</p>',
};

const config = (values: Partial<Env>) =>
  ({
    get: (key: keyof Env) => values[key],
  }) as unknown as ConfigService<Env, true>;

afterEach(() => vi.restoreAllMocks());

describe('parseSender', () => {
  it('splits a display name and address', () => {
    expect(parseSender('LendLoop <hello@gmail.com>')).toEqual({
      name: 'LendLoop',
      email: 'hello@gmail.com',
    });
  });

  it('accepts a bare address', () => {
    expect(parseSender(' hello@gmail.com ')).toEqual({
      email: 'hello@gmail.com',
    });
  });
});

describe('BrevoEmailSender', () => {
  const sender = () =>
    new BrevoEmailSender(
      config({
        EMAIL_FROM: 'LendLoop <hello@gmail.com>',
        BREVO_API_KEY: 'xkeysib-test',
      }),
    );

  it('posts the message to the Brevo API', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{"messageId":"1"}', { status: 201 }));

    await sender().send(message);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((init?.headers as Record<string, string>)['api-key']).toBe(
      'xkeysib-test',
    );
    expect(JSON.parse(init?.body as string)).toEqual({
      sender: { name: 'LendLoop', email: 'hello@gmail.com' },
      to: [{ email: 'neighbor@example.com' }],
      subject: 'Your code',
      textContent: 'Code: 123456',
      htmlContent: '<p>Code: 123456</p>',
    });
  });

  it('throws when Brevo rejects the message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"code":"unauthorized"}', { status: 401 }),
    );
    await expect(sender().send(message)).rejects.toThrow('HTTP 401');
  });
});

describe('CopyToLogEmailSender', () => {
  class FakeSender extends EmailSender {
    send = vi.fn<(m: EmailMessage) => Promise<void>>();
  }

  it('logs the email and sends it through the real provider', async () => {
    const logSpy = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => {});
    const inner = new FakeSender();
    inner.send.mockResolvedValue();

    await new CopyToLogEmailSender(inner).send(message);

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('123456'));
    expect(inner.send).toHaveBeenCalledWith(message);
  });

  it('still logs the email when sending fails', async () => {
    const logSpy = vi
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => {});
    const inner = new FakeSender();
    inner.send.mockRejectedValue(new Error('Brevo failed with HTTP 500'));

    await expect(new CopyToLogEmailSender(inner).send(message)).rejects.toThrow(
      'HTTP 500',
    );
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('123456'));
  });
});
