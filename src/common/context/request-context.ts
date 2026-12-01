import { AsyncLocalStorage } from 'node:async_hooks';
import { type AppLocale, DEFAULT_LOCALE } from '../i18n/locale.js';

/**
 * Per-request data available anywhere in the call stack (services, loggers,
 * Prisma extensions) without threading it through every function.
 * Later phases add the authenticated user and active community here.
 */
export interface RequestContextStore {
  requestId: string;
  /** Language resolved for this request (`?lang`, Accept-Language, default). */
  locale: AppLocale;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

export const RequestContext = {
  run<T>(store: RequestContextStore, callback: () => T): T {
    return storage.run(store, callback);
  },

  get(): RequestContextStore | undefined {
    return storage.getStore();
  },

  get requestId(): string | undefined {
    return storage.getStore()?.requestId;
  },

  /** Current request language; `en` outside a request (jobs, scripts). */
  get locale(): AppLocale {
    return storage.getStore()?.locale ?? DEFAULT_LOCALE;
  },
};
