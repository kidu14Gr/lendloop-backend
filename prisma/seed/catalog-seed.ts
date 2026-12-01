import { z } from 'zod';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { CategoryScope } from '../../src/generated/prisma/enums.js';
import {
  nameTranslationsSchema,
  suggestedPriceSchema,
} from '../../src/modules/catalog/catalog.schemas.js';

/**
 * Global categories and catalog item templates, loaded from
 * `prisma/seed-data/*.json`. Uses the same validation schemas as the admin
 * API, so seed data can never be something the API would refuse.
 *
 * Idempotent: entries are matched by `slug`. Re-running updates names,
 * scopes, icons, order, parents and prices from the files. It never
 * re-activates something an admin deactivated, and never deletes anything
 * (listings reference categories). To retire an entry, deactivate it in the
 * admin API instead of removing it from the file.
 */

const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lower-case letters, digits and dashes');

const childCategory = z.strictObject({
  slug,
  scope: z.enum(CategoryScope),
  icon: z.string().max(64).optional(),
  translations: nameTranslationsSchema,
});

const topCategory = childCategory.extend({
  children: z.array(childCategory).default([]),
});

export const categoriesFileSchema = z.array(topCategory);

export const catalogFileSchema = z.array(
  z.strictObject({
    slug,
    /** Slug of a category in categories.json. */
    category: slug,
    translations: nameTranslationsSchema,
    suggestedPrice: suggestedPriceSchema.optional(),
  }),
);

export type CategoriesFile = z.infer<typeof categoriesFileSchema>;
export type CatalogFile = z.infer<typeof catalogFileSchema>;

export interface CatalogSeed {
  categories: CategoriesFile;
  items: CatalogFile;
}

export interface SeedSummary {
  categories: { created: number; updated: number };
  items: { created: number; updated: number };
}

/** Parses both files and checks the rules that span entries. Throws listing every problem. */
export function validateCatalogSeed(
  rawCategories: unknown,
  rawItems: unknown,
): CatalogSeed {
  const categories = categoriesFileSchema.parse(rawCategories);
  const items = catalogFileSchema.parse(rawItems);
  const problems: string[] = [];

  const categorySlugs = new Map<string, string>(); // slug → scope
  for (const top of categories) {
    for (const category of [top, ...top.children]) {
      if (categorySlugs.has(category.slug)) {
        problems.push(`duplicate category slug "${category.slug}"`);
      }
      categorySlugs.set(category.slug, category.scope);
    }
    for (const child of top.children) {
      if (top.scope !== 'BOTH' && child.scope !== top.scope) {
        problems.push(
          `category "${child.slug}" (${child.scope}) doesn't fit parent "${top.slug}" (${top.scope})`,
        );
      }
    }
  }

  const itemSlugs = new Set<string>();
  for (const item of items) {
    if (itemSlugs.has(item.slug)) {
      problems.push(`duplicate catalog item slug "${item.slug}"`);
    }
    itemSlugs.add(item.slug);
    if (!categorySlugs.has(item.category)) {
      problems.push(
        `catalog item "${item.slug}" uses unknown category "${item.category}"`,
      );
    }
  }

  if (problems.length) {
    throw new Error(
      `Invalid seed data:\n${problems.map((p) => `  - ${p}`).join('\n')}`,
    );
  }
  return { categories, items };
}

/** Writes the seed in one transaction (all or nothing). */
export async function applyCatalogSeed(
  prisma: PrismaClient,
  seed: CatalogSeed,
): Promise<SeedSummary> {
  const summary: SeedSummary = {
    categories: { created: 0, updated: 0 },
    items: { created: 0, updated: 0 },
  };

  await prisma.$transaction(
    async (tx) => {
      const existing = new Map(
        (
          await tx.category.findMany({
            select: { slug: true, communityId: true },
          })
        ).map((c) => [c.slug, c.communityId]),
      );
      const categoryIds = new Map<string, string>();

      const upsertCategory = async (
        category: z.infer<typeof childCategory>,
        parentId: string | null,
        sortOrder: number,
      ) => {
        if (
          existing.has(category.slug) &&
          existing.get(category.slug) !== null
        ) {
          throw new Error(
            `slug "${category.slug}" is already used by a community category; rename the seed entry`,
          );
        }
        const data = {
          scope: category.scope,
          translations: category.translations,
          icon: category.icon ?? null,
          parentId,
          sortOrder,
        };
        const saved = await tx.category.upsert({
          where: { slug: category.slug },
          create: { slug: category.slug, communityId: null, ...data },
          update: data,
        });
        summary.categories[
          existing.has(category.slug) ? 'updated' : 'created'
        ]++;
        categoryIds.set(category.slug, saved.id);
      };

      for (const [i, top] of seed.categories.entries()) {
        await upsertCategory(top, null, i * 10);
      }
      for (const top of seed.categories) {
        const parentId = categoryIds.get(top.slug) ?? null;
        for (const [j, child] of top.children.entries()) {
          await upsertCategory(child, parentId, j * 10);
        }
      }

      const existingItems = new Set(
        (await tx.catalogItem.findMany({ select: { slug: true } })).map(
          (i) => i.slug,
        ),
      );
      for (const [i, item] of seed.items.entries()) {
        const data = {
          categoryId: categoryIds.get(item.category) as string,
          translations: item.translations,
          suggestedPriceMinor: item.suggestedPrice?.amountMinor ?? null,
          suggestedCurrency: item.suggestedPrice?.currency ?? null,
          suggestedPricingPeriod: item.suggestedPrice?.period ?? null,
          sortOrder: i * 10,
        };
        await tx.catalogItem.upsert({
          where: { slug: item.slug },
          create: { slug: item.slug, ...data },
          update: data,
        });
        summary.items[existingItems.has(item.slug) ? 'updated' : 'created']++;
      }
    },
    { timeout: 60_000 },
  );

  return summary;
}
