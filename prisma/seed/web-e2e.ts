// Prepares the database used by the web app's Playwright suite
// (lendloop-frontend/e2e). Run with `npm run e2e:web:db`.
//
// It (re)creates `lendloop_e2e_test`, applies migrations, wipes it, loads the
// reference catalog and adds a small, predictable neighborhood: one account
// per role, a pending application, an open report and a disputed loan.
// Refuses to touch any database whose name does not end in `_test`.
import { execSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import argon2 from 'argon2';
import {
  assertTestDatabase,
  ensureTestDatabase,
  resetDatabase,
} from '../../test/utils/test-database.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import type { PrismaService } from '../../src/infra/prisma/prisma.service.js';
import { applyCatalogSeed, validateCatalogSeed } from './catalog-seed.js';

export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  'postgresql://lendloop:lendloop@localhost:5432/lendloop_e2e_test';

/** Shared by every fixture account (the frontend suite uses the same value). */
const PASSWORD = 'E2e-Neighbors-2026!';
export const INVITE_CODE = 'WELCME22';

const DATA_DIR = join(import.meta.dirname, '..', 'seed-data');
const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(join(DATA_DIR, file), 'utf8'));

async function main(): Promise<void> {
  assertTestDatabase(E2E_DATABASE_URL);
  // resetDatabase() double-checks this variable before wiping anything.
  process.env.DATABASE_URL = E2E_DATABASE_URL;
  await ensureTestDatabase(E2E_DATABASE_URL);
  execSync('npx prisma migrate deploy', {
    stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL },
  });

  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: E2E_DATABASE_URL }),
  });
  try {
    await resetDatabase(prisma as unknown as PrismaService);
    await applyCatalogSeed(
      prisma,
      validateCatalogSeed(
        await readJson('categories.json'),
        await readJson('catalog-items.json'),
      ),
    );

    const passwordHash = await argon2.hash(PASSWORD, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    const now = new Date();
    const user = (email: string, displayName: string, extra = {}) =>
      prisma.user.create({
        data: {
          email,
          displayName,
          passwordHash,
          emailVerifiedAt: now,
          ...extra,
        },
      });

    const superAdmin = await user('super@e2e.lendloop.test', 'Selam Platform', {
      platformRole: 'SUPER_ADMIN',
    });
    const admin = await user('admin@e2e.lendloop.test', 'Almaz Admin');
    const lender = await user('lender@e2e.lendloop.test', 'Dawit Lender');
    const borrower = await user('borrower@e2e.lendloop.test', 'Hanna Borrower');
    const applicant = await user(
      'applicant@e2e.lendloop.test',
      'Yonas Applicant',
    );

    const community = await prisma.community.create({
      data: {
        name: 'Bole Neighbors',
        slug: 'bole-e2e',
        city: 'Addis Ababa',
        description: 'Playwright test neighborhood.',
      },
    });
    const member = (userId: string, role: 'ADMIN' | 'MEMBER') =>
      prisma.membership.create({
        data: {
          userId,
          communityId: community.id,
          role,
          status: 'ACTIVE',
          joinedAt: now,
          reviewedAt: now,
          addressLine: 'Bole, Woreda 03',
        },
      });
    await member(admin.id, 'ADMIN');
    await member(lender.id, 'MEMBER');
    await member(borrower.id, 'MEMBER');
    await prisma.membership.create({
      data: {
        userId: applicant.id,
        communityId: community.id,
        status: 'PENDING',
        addressLine: 'Bole, near Edna Mall, house 214',
        applicantNote: 'I live two doors from Almaz.',
      },
    });
    await prisma.inviteCode.create({
      data: {
        communityId: community.id,
        code: INVITE_CODE,
        createdById: admin.id,
      },
    });

    const category = await prisma.category.findFirstOrThrow({
      where: { communityId: null, parentId: { not: null }, scope: 'RENTAL' },
      orderBy: { sortOrder: 'asc' },
    });
    const listing = await prisma.listing.create({
      data: {
        communityId: community.id,
        ownerId: lender.id,
        categoryId: category.id,
        title: 'Cordless drill',
        description: '18V drill with two batteries.',
        pricingType: 'PAID',
        priceMinor: 15_000,
        currency: 'ETB',
        pricingPeriod: 'DAY',
      },
    });
    const day = 86_400_000;
    await prisma.loan.create({
      data: {
        communityId: community.id,
        listingId: listing.id,
        borrowerId: borrower.id,
        lenderId: lender.id,
        status: 'DISPUTED',
        startsAt: new Date(now.getTime() - 4 * day),
        endsAt: new Date(now.getTime() - 2 * day),
        pricingType: 'PAID',
        priceMinor: 15_000,
        currency: 'ETB',
        pricingPeriod: 'DAY',
        totalMinor: 30_000,
        paymentStatus: 'PENDING',
        decidedAt: new Date(now.getTime() - 5 * day),
        pickedUpAt: new Date(now.getTime() - 4 * day),
      },
    });
    await prisma.report.create({
      data: {
        communityId: community.id,
        reporterId: borrower.id,
        targetType: 'LISTING',
        targetId: listing.id,
        reason: 'DAMAGED_ITEM',
        description: 'The second battery does not charge.',
        snapshot: { title: listing.title },
      },
    });

    console.log(
      `E2E database ready: ${community.name} (${community.id}); super admin ${superAdmin.email}.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
