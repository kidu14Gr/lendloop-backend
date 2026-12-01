import { z } from 'zod';
import { translationsSchema } from '../../common/i18n/translations.js';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import { CategoryScope, PricingPeriod } from '../../generated/prisma/enums.js';

const slug = (max: number) =>
  z
    .string()
    .trim()
    .min(2)
    .max(max)
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      'Use lower-case letters, digits and dashes',
    );

/** Per-language text of a category or catalog item. English is required. */
export const nameTranslationsSchema = translationsSchema(
  z.strictObject({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).optional(),
  }),
);

export type NameTranslations = z.infer<typeof nameTranslationsSchema>;

// ── Categories ────────────────────────────────────────────────────

export const createCategorySchema = z.strictObject({
  slug: slug(80),
  /** Which tab shows it: RENTAL (Rentals), SHARE (Neighbor Share) or BOTH. */
  scope: z.enum(CategoryScope).default('RENTAL'),
  translations: nameTranslationsSchema,
  /** Top-level category id. Categories are at most two levels deep. */
  parentId: z.uuid().nullable().optional(),
  /** Icon name the apps understand, e.g. `hammer`, `utensils`. */
  icon: z.string().trim().max(64).nullable().optional(),
  sortOrder: z.number().int().min(-1000).max(1000).default(0),
  isActive: z.boolean().default(true),
});

export type CreateCategoryInput = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = z
  .strictObject({
    scope: z.enum(CategoryScope).optional(),
    translations: nameTranslationsSchema.optional(),
    parentId: z.uuid().nullable().optional(),
    icon: z.string().trim().max(64).nullable().optional(),
    sortOrder: z.number().int().min(-1000).max(1000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

/** Which tab is asking: RENTAL also gets BOTH categories, SHARE likewise. */
export const categoryTab = z.enum(['RENTAL', 'SHARE']);
export type CategoryTab = z.infer<typeof categoryTab>;

export const listCategoriesQuerySchema = z.object({
  scope: categoryTab.optional(),
  /** Adds that community's own categories to the global ones. */
  communityId: z.uuid().optional(),
});

export type ListCategoriesQuery = z.infer<typeof listCategoriesQuerySchema>;

// ── Catalog items ─────────────────────────────────────────────────

export const suggestedPriceSchema = z.strictObject({
  /** Smallest currency unit (santim for ETB): 15000 = 150.00 ETB. */
  amountMinor: z.number().int().positive().max(100_000_000),
  currency: z.string().regex(/^[A-Z]{3}$/, 'ISO 4217, e.g. ETB'),
  period: z.enum(PricingPeriod),
});

export const createCatalogItemSchema = z.strictObject({
  slug: slug(120),
  categoryId: z.uuid(),
  translations: nameTranslationsSchema,
  /** Pre-fills the price when a member lists this item. Omit for free/unknown. */
  suggestedPrice: suggestedPriceSchema.nullable().optional(),
  sortOrder: z.number().int().min(-1000).max(1000).default(0),
  isActive: z.boolean().default(true),
});

export type CreateCatalogItemInput = z.infer<typeof createCatalogItemSchema>;

export const updateCatalogItemSchema = z
  .strictObject({
    categoryId: z.uuid().optional(),
    translations: nameTranslationsSchema.optional(),
    suggestedPrice: suggestedPriceSchema.nullable().optional(),
    sortOrder: z.number().int().min(-1000).max(1000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export type UpdateCatalogItemInput = z.infer<typeof updateCatalogItemSchema>;

export const listCatalogItemsQuerySchema = paginationQuerySchema.extend({
  categoryId: z.uuid().optional(),
  /** Matches the English or Amharic name (typo-tolerant). */
  q: z.string().trim().min(1).max(80).optional(),
});

export type ListCatalogItemsQuery = z.infer<typeof listCatalogItemsQuerySchema>;

export const adminListQuerySchema = z.object({
  /** Include inactive entries. */
  includeInactive: z.stringbool().default(true),
});
