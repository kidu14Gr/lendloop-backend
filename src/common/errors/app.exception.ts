import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes.js';

/** Values clients may interpolate into translated error messages. */
export type ErrorParamValue =
  string | number | boolean | null | readonly string[];

/** One field-level problem, e.g. from request validation. */
export interface ErrorDetail {
  /** Dot-path of the offending field (`price.amount`), or empty for the whole input. */
  field: string;
  message: string;
}

export interface AppExceptionOptions {
  /** English developer-facing message. Clients show translated text based on `code`. */
  message?: string;
  details?: ErrorDetail[];
  /** Values a client may interpolate into its translated message (e.g. `{ max: 5 }`). */
  params?: Record<string, ErrorParamValue>;
  cause?: unknown;
}

/**
 * The one exception type feature code should throw for expected failures.
 * Carries a stable `code` that the global filter puts on the wire.
 *
 * @example throw new AppException(ErrorCode.NOT_FOUND, HttpStatus.NOT_FOUND, { message: 'Listing not found' });
 */
export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly details?: ErrorDetail[];
  readonly params?: AppExceptionOptions['params'];

  constructor(
    code: ErrorCode,
    status: HttpStatus,
    options: AppExceptionOptions = {},
  ) {
    super(options.message ?? code, status, { cause: options.cause });
    this.code = code;
    this.details = options.details;
    this.params = options.params;
  }
}
