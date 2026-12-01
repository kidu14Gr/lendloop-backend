import { z } from 'zod';
import { type AppLocale, DEFAULT_LOCALE, SUPPORTED_LOCALES } from './locale.js';

/**
 * Shape of a `translations` JSONB column:
 * `{ "en": { name: "Power tools" }, "am": { name: "የኃይል መሳሪያዎች" } }`.
 * English is required (it is the fallback); other languages are optional.
 */
export type Translations<T> = { en: T } & Partial<Record<AppLocale, T>>;

/**
 * Builds a Zod schema for a translations object whose per-language value
 * matches `fields`. Use it to validate admin input before saving.
 *
 * @example translationsSchema(z.object({ name: z.string().min(1) }))
 */
export function translationsSchema<T extends z.ZodType>(
  fields: T,
): z.ZodType<Translations<z.output<T>>, Translations<z.input<T>>> {
  const shape = Object.fromEntries(
    SUPPORTED_LOCALES.map((locale) => [
      locale,
      locale === DEFAULT_LOCALE ? fields : fields.optional(),
    ]),
  );
  // The runtime shape is { en: fields, am?: fields }; the cast states that type.
  return z.strictObject(shape) as unknown as z.ZodType<
    Translations<z.output<T>>,
    Translations<z.input<T>>
  >;
}

/**
 * Returns the value for `locale`, falling back to English when that
 * language has not been translated yet.
 */
export function pickTranslation<T>(
  translations: Translations<T>,
  locale: AppLocale,
): T {
  return translations[locale] ?? translations.en;
}
