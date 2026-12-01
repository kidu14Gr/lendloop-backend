import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import {
  AppException,
  type ErrorDetail,
  type ErrorParamValue,
} from '../errors/app.exception.js';
import { ErrorCode, STATUS_TO_ERROR_CODE } from '../errors/error-codes.js';

/** The single error shape every endpoint returns. Documented in Swagger. */
export interface ErrorResponseBody {
  statusCode: number;
  code: ErrorCode;
  message: string;
  details?: ErrorDetail[];
  params?: Record<string, ErrorParamValue>;
  requestId?: string;
  path: string;
  timestamp: string;
}

/**
 * Converts anything thrown during a request into `ErrorResponseBody`.
 * - AppException → its own code/details.
 * - Other HttpException (Nest built-ins, body-parser) → code from status.
 * - Anything else → 500 INTERNAL_ERROR; the real error is logged, never sent.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('ExceptionFilter');

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.adapterHost;
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();

    const body = this.toBody(exception, request);

    if (body.statusCode >= 500) {
      this.logger.error(
        `Unhandled error on ${request.method} ${body.path}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    httpAdapter.reply(ctx.getResponse(), body, body.statusCode);
  }

  private toBody(exception: unknown, request: Request): ErrorResponseBody {
    const base = {
      requestId: request.requestId,
      path: request.originalUrl?.split('?')[0] ?? request.url,
      timestamp: new Date().toISOString(),
    };

    if (exception instanceof AppException) {
      return {
        statusCode: exception.getStatus(),
        code: exception.code,
        message: exception.message,
        ...(exception.details && { details: exception.details }),
        ...(exception.params && { params: exception.params }),
        ...base,
      };
    }

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      return {
        statusCode,
        code: STATUS_TO_ERROR_CODE[statusCode] ?? this.fallbackCode(statusCode),
        message:
          statusCode >= 500
            ? 'Internal server error'
            : this.extractMessage(exception),
        ...base,
      };
    }

    // Errors from Express middleware (e.g. body-parser) carry a numeric `status`.
    const status = this.extractStatus(exception);
    if (status && status < 500) {
      return {
        statusCode: status,
        code: STATUS_TO_ERROR_CODE[status] ?? ErrorCode.BAD_REQUEST,
        message: exception instanceof Error ? exception.message : 'Bad request',
        ...base,
      };
    }

    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: 'Internal server error',
      ...base,
    };
  }

  private extractMessage(exception: HttpException): string {
    const response = exception.getResponse();
    if (typeof response === 'string') return response;
    const message = (response as { message?: unknown }).message;
    if (Array.isArray(message)) return message.join('; ');
    return typeof message === 'string' ? message : exception.message;
  }

  private extractStatus(exception: unknown): number | undefined {
    if (typeof exception !== 'object' || exception === null) return undefined;
    const { status, statusCode } = exception as {
      status?: unknown;
      statusCode?: unknown;
    };
    const value = typeof status === 'number' ? status : statusCode;
    return typeof value === 'number' && value >= 400 && value < 600
      ? value
      : undefined;
  }

  private fallbackCode(statusCode: number): ErrorCode {
    return statusCode >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.BAD_REQUEST;
  }
}
