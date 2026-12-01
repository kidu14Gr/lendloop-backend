import {
  type ArgumentsHost,
  BadRequestException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { AppException } from '../errors/app.exception.js';
import { ErrorCode } from '../errors/error-codes.js';
import {
  AllExceptionsFilter,
  type ErrorResponseBody,
} from './all-exceptions.filter.js';

function setup() {
  const reply = vi.fn();
  const filter = new AllExceptionsFilter({
    httpAdapter: { reply },
  } as unknown as HttpAdapterHost);
  const request = {
    method: 'GET',
    originalUrl: '/api/v1/things?x=1',
    requestId: 'req-12345678',
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
    }),
  } as unknown as ArgumentsHost;

  const run = (exception: unknown): ErrorResponseBody => {
    filter.catch(exception, host);
    const [, body, status] = reply.mock.calls.at(-1)!;
    expect(status).toBe((body as ErrorResponseBody).statusCode);
    return body as ErrorResponseBody;
  };
  return { run };
}

describe('AllExceptionsFilter', () => {
  it('serializes AppException with code, details and params', () => {
    const body = setup().run(
      new AppException(ErrorCode.VALIDATION_FAILED, HttpStatus.BAD_REQUEST, {
        message: 'bad',
        details: [{ field: 'title', message: 'Required' }],
        params: { max: 5 },
      }),
    );
    expect(body).toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      message: 'bad',
      details: [{ field: 'title', message: 'Required' }],
      params: { max: 5 },
      requestId: 'req-12345678',
      path: '/api/v1/things',
    });
    expect(Date.parse(body.timestamp)).not.toBeNaN();
  });

  it('maps Nest HttpExceptions to a code by status', () => {
    expect(setup().run(new NotFoundException('nope'))).toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'nope',
    });
    expect(setup().run(new BadRequestException(['a', 'b']))).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'a; b',
    });
  });

  it('maps middleware errors that carry a 4xx status', () => {
    const parseError = Object.assign(new SyntaxError('Unexpected token'), {
      status: 400,
    });
    expect(setup().run(parseError)).toMatchObject({
      statusCode: 400,
      code: 'BAD_REQUEST',
    });
  });

  it('hides internals of unknown errors behind INTERNAL_ERROR (and logs them)', () => {
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const body = setup().run(new Error('db password is hunter2'));
    expect(logError).toHaveBeenCalledOnce();
    logError.mockRestore();
    expect(body).toMatchObject({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });
});
