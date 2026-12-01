import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** Probe endpoints are hit constantly by Docker/Nginx; keep them out of normal logs. */
const QUIET_PATHS = /^\/health(\/|$)/;

const logger = new Logger('HTTP');

/**
 * One structured access-log line per request, written when the response
 * finishes (so 404s and errors are included). Never logs bodies or headers,
 * which may contain tokens or personal data.
 */
export function httpLoggerMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const startedAt = process.hrtime.bigint();

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const path = req.originalUrl.split('?')[0];
    const entry = {
      requestId: req.requestId,
      method: req.method,
      path,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 10) / 10,
      ip: req.ip,
    };
    const message = `${req.method} ${path} ${res.statusCode}`;

    if (res.statusCode >= 500) logger.warn(message, entry);
    else if (QUIET_PATHS.test(path)) logger.debug(message, entry);
    else logger.log(message, entry);
  });

  next();
}
