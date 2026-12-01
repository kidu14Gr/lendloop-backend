import { AsyncLocalStorage } from 'node:async_hooks';
import { type AppLocale, DEFAULT_LOCALE } from '../i18n/locale.js';

/**
 * Per-request data available anywhere in the call stack (services, loggers,
 * Prisma extensions) without threading it through every function.
 * AuthGuard adds the authenticated user id.
 */
export interface RequestContextStore {
  requestId: string;
  /** Language resolved for this request (`?lang`, Accept-Language, user preference, default). */
  locale: AppLocale;
  /** True when the client chose the language (`?lang` / Accept-Language); then the saved preference is not applied. */
  localeExplicit: boolean;
  /** Client IP (respects TRUST_PROXY), for audit logs. */
  ip?: string;
  /** Internal id of the authenticated user, set by AuthGuard. */
  userId?: string;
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

  get userId(): string | undefined {
    return storage.getStore()?.userId;
  },

  /** Current request language; `en` outside a request (jobs, scripts). */
  get locale(): AppLocale {
    return storage.getStore()?.locale ?? DEFAULT_LOCALE;
  },
};
