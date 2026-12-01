import 'express-serve-static-core';

declare module 'express-serve-static-core' {
  interface Request {
    /** Correlation id set by RequestIdMiddleware; echoed in the `x-request-id` header. */
    requestId: string;
  }
}
