import { ConsoleLogger, type LogLevel } from '@nestjs/common';
import { LOG_LEVELS, type LogLevelName } from '../../config/env.schema.js';

/** Property names whose values are masked in structured log params. */
const REDACTED_KEYS = [
  'authorization',
  'cookie',
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'apiKey',
];

/** `warn` → ['warn', 'error', 'fatal'] (the minimum level and everything above it). */
export function levelsFrom(minimum: LogLevelName): LogLevel[] {
  return LOG_LEVELS.slice(LOG_LEVELS.indexOf(minimum));
}

/**
 * Production: one JSON object per line on stdout/stderr (collected by Docker
 * and shipped by whatever log driver the host uses). Development: colored,
 * human-readable output.
 */
export function createLogger(options: {
  json: boolean;
  level: LogLevelName;
}): ConsoleLogger {
  return new ConsoleLogger({
    json: options.json,
    logLevels: levelsFrom(options.level),
    redact: REDACTED_KEYS,
  });
}
