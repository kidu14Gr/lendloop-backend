import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request data available anywhere in the call stack (services, loggers,
 * Prisma extensions) without threading it through every function.
 * Later phases add the authenticated user and active community here.
 */
export interface RequestContextStore {
  requestId: string;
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
};
