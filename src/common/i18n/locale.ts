/**
 * Supported UI languages. Must stay in sync with the `Locale` enum in
 * prisma/schema.prisma. To add a language: add it in both places and provide
 * translations for admin content; nothing else changes.
 */
export const SUPPORTED_LOCALES = ['en', 'am'] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = 'en';

/** Query parameter clients may use to force a language (e.g. `?lang=am`). */
export const LOCALE_QUERY_PARAM = 'lang';

export function isSupportedLocale(value: unknown): value is AppLocale {
  return (
    typeof value === 'string' &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

/** `am-ET` → `am`, `EN` → `en`; unsupported → undefined. */
export function normalizeLocale(
  value: string | undefined | null,
): AppLocale | undefined {
  if (!value) return undefined;
  const base = value.trim().toLowerCase().split(/[-_]/)[0];
  return isSupportedLocale(base) ? base : undefined;
}

/**
 * Picks the best supported language from an Accept-Language header,
 * honoring q-weights: `am-ET,am;q=0.9,en;q=0.8` → `am`.
 */
export function parseAcceptLanguage(
  header: string | undefined | null,
): AppLocale | undefined {
  if (!header) return undefined;

  const candidates = header
    .split(',')
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(';');
      const qParam = params.find((p) => p.trim().startsWith('q='));
      const q = qParam ? Number(qParam.trim().slice(2)) : 1;
      return {
        locale: normalizeLocale(tag),
        q: Number.isNaN(q) ? 0 : q,
        index,
      };
    })
    .filter(
      (c): c is { locale: AppLocale; q: number; index: number } =>
        c.locale !== undefined && c.q > 0,
    )
    .sort((a, b) => b.q - a.q || a.index - b.index);

  return candidates[0]?.locale;
}

/**
 * The language the client asked for explicitly (`?lang=` first, then
 * Accept-Language), or undefined when it expressed no supported preference.
 */
export function resolveRequestedLocale(input: {
  query?: unknown;
  acceptLanguage?: string | null;
}): AppLocale | undefined {
  return (
    normalizeLocale(
      typeof input.query === 'string' ? input.query : undefined,
    ) ?? parseAcceptLanguage(input.acceptLanguage)
  );
}

/**
 * Resolution order (first match wins):
 * 1. explicit `?lang=` query (useful for links and testing)
 * 2. `Accept-Language` header (the web/mobile header toggle sets this)
 * 3. user's saved preference (applied by AuthGuard after sign-in)
 * 4. default (`en`)
 */
export function resolveLocale(input: {
  query?: unknown;
  acceptLanguage?: string | null;
  userPreference?: string | null;
}): AppLocale {
  return (
    resolveRequestedLocale(input) ??
    normalizeLocale(input.userPreference) ??
    DEFAULT_LOCALE
  );
}
