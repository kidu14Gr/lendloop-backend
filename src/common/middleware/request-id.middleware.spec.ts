import type { NextFunction, Request, Response } from 'express';
import {
  REQUEST_ID_HEADER,
  requestIdMiddleware,
} from './request-id.middleware.js';

function run(incoming?: string) {
  const req = { get: vi.fn(() => incoming) } as unknown as Request;
  const setHeader = vi.fn();
  const next = vi.fn() as NextFunction;
  requestIdMiddleware(req, { setHeader } as unknown as Response, next);
  return { req, setHeader, next };
}

describe('requestIdMiddleware', () => {
  it('generates a UUID when no id is supplied', () => {
    const { req, setHeader, next } = run();
    expect(req.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(setHeader).toHaveBeenCalledWith(REQUEST_ID_HEADER, req.requestId);
    expect(next).toHaveBeenCalledOnce();
  });

  it('keeps a safe upstream id', () => {
    expect(run('nginx-abc12345').req.requestId).toBe('nginx-abc12345');
  });

  it.each(['short', 'has spaces in it', 'x'.repeat(200), 'inject\nnewline'])(
    'replaces an unsafe upstream id (%s)',
    (bad) => {
      expect(run(bad).req.requestId).not.toBe(bad);
    },
  );
});
