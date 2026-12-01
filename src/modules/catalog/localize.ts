import { RequestContext } from '../../common/context/request-context.js';
import {
  type NameTranslations,
  nameTranslationsSchema,
} from './catalog.schemas.js';

/**
 * Name and description in the request's language, falling back to English
 * field by field (an Amharic name without an Amharic description still gets
 * the English description). A malformed stored row falls back to the slug
 * instead of breaking the whole list.
 */
export function localize(
  translations: unknown,
  fallbackName: string,
): { name: string; description: string | null } {
  const parsed = nameTranslationsSchema.safeParse(translations);
  if (!parsed.success) return { name: fallbackName, description: null };
  const all: NameTranslations = parsed.data;
  const local = all[RequestContext.locale];
  return {
    name: local?.name ?? all.en.name,
    description: local?.description ?? all.en.description ?? null,
  };
}
