import { z } from 'zod';
import {
  normalizeLocale,
  parseAcceptLanguage,
  resolveLocale,
} from './locale.js';
import { pickTranslation, translationsSchema } from './translations.js';

describe('locale resolution', () => {
  it.each([
    ['am', 'am'],
    ['AM-et', 'am'],
    ['en_US', 'en'],
    ['fr', undefined],
    ['', undefined],
  ])('normalizeLocale(%j) → %j', (input, expected) => {
    expect(normalizeLocale(input)).toBe(expected);
  });

  it.each([
    ['am-ET,am;q=0.9,en;q=0.8', 'am'],
    ['fr-FR,fr;q=0.9,en;q=0.5,am;q=0.4', 'en'],
    ['en;q=0.2, am;q=0.8', 'am'],
    ['am;q=0, en', 'en'],
    ['*', undefined],
    ['fr, de', undefined],
  ])('parseAcceptLanguage(%j) → %j', (header, expected) => {
    expect(parseAcceptLanguage(header)).toBe(expected);
  });

  it('prefers ?lang over Accept-Language over user preference', () => {
    expect(resolveLocale({ query: 'am', acceptLanguage: 'en' })).toBe('am');
    expect(resolveLocale({ acceptLanguage: 'am', userPreference: 'en' })).toBe(
      'am',
    );
    expect(resolveLocale({ userPreference: 'am' })).toBe('am');
    expect(resolveLocale({ query: 'xx', acceptLanguage: 'fr' })).toBe('en');
  });
});

describe('translations', () => {
  const schema = translationsSchema(z.object({ name: z.string().min(1) }));

  it('requires English and allows Amharic', () => {
    expect(schema.safeParse({ en: { name: 'Drill' } }).success).toBe(true);
    expect(
      schema.safeParse({ en: { name: 'Drill' }, am: { name: 'መሰርሰሪያ' } })
        .success,
    ).toBe(true);
    expect(schema.safeParse({ am: { name: 'መሰርሰሪያ' } }).success).toBe(false);
  });

  it('rejects unsupported languages', () => {
    expect(
      schema.safeParse({ en: { name: 'Drill' }, fr: { name: 'Perceuse' } })
        .success,
    ).toBe(false);
  });

  it('falls back to English when a translation is missing', () => {
    expect(pickTranslation({ en: { name: 'Drill' } }, 'am')).toEqual({
      name: 'Drill',
    });
    expect(
      pickTranslation({ en: { name: 'Drill' }, am: { name: 'መሰርሰሪያ' } }, 'am'),
    ).toEqual({ name: 'መሰርሰሪያ' });
  });
});
