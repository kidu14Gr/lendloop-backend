import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { RequestContext } from '../context/request-context.js';

/**
 * Opens the AsyncLocalStorage RequestContext for the rest of the request.
 *
 * Applied through Nest's MiddlewareConsumer (see AppModule), which runs
 * *after* body parsing: body-parser's stream callbacks can drop async
 * context, so the store must be entered once the body is already read.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, _res: Response, next: NextFunction): void {
    RequestContext.run({ requestId: req.requestId }, () => next());
  }
}
