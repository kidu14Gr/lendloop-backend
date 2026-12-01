import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { RequestContext } from '../context/request-context.js';
import { LOCALE_QUERY_PARAM, resolveLocale } from '../i18n/locale.js';

/**
 * Opens the AsyncLocalStorage RequestContext for the rest of the request and
 * resolves the request language.
 *
 * Applied through Nest's MiddlewareConsumer (see AppModule), which runs
 * *after* body parsing: body-parser's stream callbacks can drop async
 * context, so the store must be entered once the body is already read.
 */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    const locale = resolveLocale({
      query: req.query[LOCALE_QUERY_PARAM],
      acceptLanguage: req.get('accept-language'),
    });

    // Responses differ by language: tell clients and caches.
    res.setHeader('Content-Language', locale);
    res.vary('Accept-Language');

    RequestContext.run({ requestId: req.requestId, locale }, () => next());
  }
}
