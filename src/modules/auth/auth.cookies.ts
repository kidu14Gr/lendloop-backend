import type { Request, Response } from 'express';

/** Refresh token: httpOnly, only sent to the auth endpoints. */
export const REFRESH_COOKIE = 'll_refresh';
/** Harmless "signed in" flag the web app reads for redirects (no secret). */
export const SESSION_COOKIE = 'll_session';
const REFRESH_PATH = '/api/v1/auth';

export interface CookieSettings {
  domain?: string;
  secure: boolean;
}

export function setAuthCookies(
  res: Response,
  refreshToken: string,
  expiresAt: Date,
  settings: CookieSettings,
): void {
  const common = {
    domain: settings.domain || undefined,
    secure: settings.secure,
    sameSite: 'lax' as const,
    expires: expiresAt,
  };
  res.cookie(REFRESH_COOKIE, refreshToken, {
    ...common,
    httpOnly: true,
    path: REFRESH_PATH,
  });
  res.cookie(SESSION_COOKIE, '1', { ...common, httpOnly: false, path: '/' });
}

export function clearAuthCookies(
  res: Response,
  settings: CookieSettings,
): void {
  const common = {
    domain: settings.domain || undefined,
    secure: settings.secure,
    sameSite: 'lax' as const,
  };
  res.clearCookie(REFRESH_COOKIE, {
    ...common,
    httpOnly: true,
    path: REFRESH_PATH,
  });
  res.clearCookie(SESSION_COOKIE, { ...common, path: '/' });
}

/** Reads one cookie without a cookie-parser dependency. */
export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name)
      return decodeURIComponent(part.slice(index + 1).trim());
  }
  return undefined;
}
