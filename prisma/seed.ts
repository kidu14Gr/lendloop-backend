// Seeds reference data: global categories and catalog item templates.
// Run with `npm run db:seed` (or `npx prisma db seed`). Safe to re-run.
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { applyCatalogSeed, validateCatalogSeed } from './seed/catalog-seed.js';

const DATA_DIR = join(import.meta.dirname, 'seed-data');

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(join(DATA_DIR, file), 'utf8'));
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');

  const seed = validateCatalogSeed(
    await readJson('categories.json'),
    await readJson('catalog-items.json'),
  );

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }),
  });
  try {
    const summary = await applyCatalogSeed(prisma, seed);
    console.log(
      `Seed complete: categories ${summary.categories.created} created / ${summary.categories.updated} updated; ` +
        `catalog items ${summary.items.created} created / ${summary.items.updated} updated.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
