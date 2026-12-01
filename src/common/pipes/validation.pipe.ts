import { HttpStatus, StandardSchemaValidationPipe } from '@nestjs/common';
import { AppException, type ErrorDetail } from '../errors/app.exception.js';
import { ErrorCode } from '../errors/error-codes.js';

type Issue = {
  message: string;
  path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>;
};

export function issuesToDetails(issues: ReadonlyArray<Issue>): ErrorDetail[] {
  return issues.map((issue) => ({
    field: (issue.path ?? [])
      .map((segment) =>
        String(typeof segment === 'object' ? segment.key : segment),
      )
      .join('.'),
    message: issue.message,
  }));
}

/**
 * Global validation pipe. Validates any `@Body/@Query/@Param({ schema })`
 * against its Zod (Standard Schema) schema and turns failures into a
 * `VALIDATION_FAILED` error with per-field details the web forms can map to
 * inputs. Parameters without a schema pass through untouched.
 */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      new AppException(ErrorCode.VALIDATION_FAILED, HttpStatus.BAD_REQUEST, {
        message: 'Request validation failed',
        details: issuesToDetails(issues),
      }),
  });
}
