import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import {
  applyCatalogSeed,
  validateCatalogSeed,
} from '../prisma/seed/catalog-seed.js';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { signUp } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { resetDatabase } from './utils/test-database.js';

const dataDir = join(import.meta.dirname, '..', 'prisma', 'seed-data');
const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(join(dataDir, file), 'utf8'));

describe('Seed data (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  it('the real seed files are valid and fully bilingual', async () => {
    const seed = validateCatalogSeed(
      await readJson('categories.json'),
      await readJson('catalog-items.json'),
    );
    const allCategories = seed.categories.flatMap((c) => [c, ...c.children]);
    for (const entry of [...allCategories, ...seed.items]) {
      expect(entry.translations.am?.name, entry.slug).toBeTruthy();
    }
    expect(seed.categories.length).toBeGreaterThanOrEqual(10);
    expect(seed.items.length).toBeGreaterThanOrEqual(80);
  });

  it('is idempotent and never re-activates what an admin hid', async () => {
    const seed = validateCatalogSeed(
      await readJson('categories.json'),
      await readJson('catalog-items.json'),
    );
    const total = seed.categories.reduce(
      (n, c) => n + 1 + c.children.length,
      0,
    );

    const first = await applyCatalogSeed(prisma, seed);
    expect(first.categories).toEqual({ created: total, updated: 0 });
    expect(first.items).toEqual({ created: seed.items.length, updated: 0 });

    await prisma.category.update({
      where: { slug: 'books' },
      data: { isActive: false },
    });

    const second = await applyCatalogSeed(prisma, seed);
    expect(second.categories).toEqual({ created: 0, updated: total });
    expect(await prisma.category.count()).toBe(total);
    expect(await prisma.catalogItem.count()).toBe(seed.items.length);
    expect(
      (await prisma.category.findUniqueOrThrow({ where: { slug: 'books' } }))
        .isActive,
    ).toBe(false);
  });

  it('serves the seeded tabs through the API', async () => {
    const user = await signUp(app, prisma);
    const share = await request(app.getHttpServer())
      .get('/api/v1/categories?scope=SHARE&lang=am')
      .set('Authorization', user.auth)
      .expect(200);
    const slugs = share.body.map((c: { slug: string }) => c.slug);
    expect(slugs).toEqual(expect.arrayContaining(['kitchen', 'food-pantry']));
    expect(slugs).not.toContain('tools'); // RENTAL-only
    const kitchen = share.body.find(
      (c: { slug: string }) => c.slug === 'kitchen',
    );
    expect(kitchen.name).toBe('ወጥ ቤት');
    expect(kitchen.children.map((c: { slug: string }) => c.slug)).toEqual(
      expect.arrayContaining(['coffee-ceremony', 'dishes-serving']),
    );

    const search = await request(app.getHttpServer())
      .get(`/api/v1/catalog-items?q=${encodeURIComponent('ጀነሬተር')}`)
      .set('Authorization', user.auth)
      .expect(200);
    expect(search.body.items.map((i: { slug: string }) => i.slug)).toEqual(
      expect.arrayContaining(['portable-generator', 'large-generator']),
    );
  });

  it('reports every cross-entry problem at once', () => {
    let message = '';
    try {
      validateCatalogSeed(
        [
          {
            slug: 'a',
            scope: 'RENTAL',
            translations: { en: { name: 'A' } },
            children: [
              {
                slug: 'b',
                scope: 'SHARE',
                translations: { en: { name: 'B' } },
              },
              {
                slug: 'a',
                scope: 'RENTAL',
                translations: { en: { name: 'A2' } },
              },
            ],
          },
        ],
        [
          {
            slug: 'x',
            category: 'missing',
            translations: { en: { name: 'X' } },
          },
        ],
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(`"b" (SHARE) doesn't fit parent "a" (RENTAL)`);
    expect(message).toContain('duplicate category slug "a"');
    expect(message).toContain('unknown category "missing"');
  });
});
