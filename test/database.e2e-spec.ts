import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { createTestApp } from './utils/create-test-app.js';
import { resetDatabase } from './utils/test-database.js';

/**
 * Proves the schema enforces its own invariants at the database level
 * (CHECK constraints, extensions), independent of application code.
 */
describe('Database schema (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  /** Minimal valid graph: community, user, category. */
  async function seedBase() {
    const community = await prisma.community.create({
      data: { name: 'Bole Test', slug: 'bole-test' },
    });
    const owner = await prisma.user.create({
      data: {
        clerkId: 'user_owner',
        email: 'owner@example.com',
        displayName: 'Owner',
      },
    });
    const borrower = await prisma.user.create({
      data: {
        clerkId: 'user_borrower',
        email: 'borrower@example.com',
        displayName: 'Borrower',
      },
    });
    const category = await prisma.category.create({
      data: {
        slug: 'power-tools',
        translations: {
          en: { name: 'Power tools' },
          am: { name: 'የኃይል መሳሪያዎች' },
        },
      },
    });
    return { community, owner, borrower, category };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  it('generates time-ordered UUIDv7 primary keys', async () => {
    const { community } = await seedBase();
    expect(community.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('applies community defaults (Ethiopia, ETB, en + am)', async () => {
    const { community } = await seedBase();
    expect(community).toMatchObject({
      country: 'ET',
      currency: 'ETB',
      timezone: 'Africa/Addis_Ababa',
      defaultLocale: 'en',
      supportedLocales: ['en', 'am'],
    });
  });

  describe('listing pricing rules', () => {
    it('accepts a FREE listing and a fully priced PAID listing', async () => {
      const { community, owner, category } = await seedBase();
      const base = {
        communityId: community.id,
        ownerId: owner.id,
        categoryId: category.id,
      };

      await expect(
        prisma.listing.create({ data: { ...base, title: 'Ladder' } }),
      ).resolves.toMatchObject({ pricingType: 'FREE', priceMinor: null });

      await expect(
        prisma.listing.create({
          data: {
            ...base,
            title: 'Cordless drill',
            pricingType: 'PAID',
            priceMinor: 15000,
            currency: 'ETB',
            pricingPeriod: 'DAY',
          },
        }),
      ).resolves.toMatchObject({ priceMinor: 15000 });
    });

    it('rejects a PAID listing without price, currency or period', async () => {
      const { community, owner, category } = await seedBase();
      await expect(
        prisma.listing.create({
          data: {
            communityId: community.id,
            ownerId: owner.id,
            categoryId: category.id,
            title: 'Generator',
            pricingType: 'PAID',
          },
        }),
      ).rejects.toThrow(/listings_pricing_chk/);
    });

    it('rejects a FREE listing that carries a price', async () => {
      const { community, owner, category } = await seedBase();
      await expect(
        prisma.listing.create({
          data: {
            communityId: community.id,
            ownerId: owner.id,
            categoryId: category.id,
            title: 'Wheelbarrow',
            priceMinor: 500,
            currency: 'ETB',
          },
        }),
      ).rejects.toThrow(/listings_pricing_chk/);
    });

    it('rejects zero quantity and malformed currency codes', async () => {
      const { community, owner, category } = await seedBase();
      const base = {
        communityId: community.id,
        ownerId: owner.id,
        categoryId: category.id,
      };
      await expect(
        prisma.listing.create({ data: { ...base, title: 'Saw', quantity: 0 } }),
      ).rejects.toThrow(/listings_quantity_chk/);
      await expect(
        prisma.listing.create({
          data: {
            ...base,
            title: 'Saw',
            pricingType: 'PAID',
            priceMinor: 100,
            currency: 'etb',
            pricingPeriod: 'DAY',
          },
        }),
      ).rejects.toThrow(/currency_chk/);
    });
  });

  describe('loan and review rules', () => {
    async function seedListing() {
      const base = await seedBase();
      const listing = await prisma.listing.create({
        data: {
          communityId: base.community.id,
          ownerId: base.owner.id,
          categoryId: base.category.id,
          title: 'Drill',
        },
      });
      return { ...base, listing };
    }

    it('rejects a loan that ends before it starts', async () => {
      const { community, owner, borrower, listing } = await seedListing();
      await expect(
        prisma.loan.create({
          data: {
            communityId: community.id,
            listingId: listing.id,
            borrowerId: borrower.id,
            lenderId: owner.id,
            pricingType: 'FREE',
            startsAt: new Date('2027-01-02T10:00:00Z'),
            endsAt: new Date('2027-01-01T10:00:00Z'),
          },
        }),
      ).rejects.toThrow(/loans_period_chk/);
    });

    it('rejects borrowing your own item', async () => {
      const { community, owner, listing } = await seedListing();
      await expect(
        prisma.loan.create({
          data: {
            communityId: community.id,
            listingId: listing.id,
            borrowerId: owner.id,
            lenderId: owner.id,
            pricingType: 'FREE',
            startsAt: new Date('2027-01-01T10:00:00Z'),
            endsAt: new Date('2027-01-02T10:00:00Z'),
          },
        }),
      ).rejects.toThrow(/loans_parties_chk/);
    });

    it('rejects ratings outside 1–5', async () => {
      const { community, owner, borrower, listing } = await seedListing();
      const loan = await prisma.loan.create({
        data: {
          communityId: community.id,
          listingId: listing.id,
          borrowerId: borrower.id,
          lenderId: owner.id,
          pricingType: 'FREE',
          startsAt: new Date('2027-01-01T10:00:00Z'),
          endsAt: new Date('2027-01-02T10:00:00Z'),
        },
      });
      await expect(
        prisma.review.create({
          data: {
            loanId: loan.id,
            reviewerId: borrower.id,
            revieweeId: owner.id,
            rating: 6,
          },
        }),
      ).rejects.toThrow(/reviews_rating_chk/);
    });
  });

  it('stores e-mails lower-cased only', async () => {
    await expect(
      prisma.user.create({
        data: {
          clerkId: 'user_x',
          email: 'Mixed@Example.com',
          displayName: 'X',
        },
      }),
    ).rejects.toThrow(/users_email_lowercase_chk/);
  });

  it('finds Amharic listing titles with typo-tolerant trigram search', async () => {
    const { community, owner, category } = await seedBase();
    await prisma.listing.create({
      data: {
        communityId: community.id,
        ownerId: owner.id,
        categoryId: category.id,
        title: 'የኤሌክትሪክ መሰርሰሪያ',
        language: 'am',
      },
    });

    // "መሰርስሪያ" is a misspelling of "መሰርሰሪያ" (drill).
    const rows = await prisma.$queryRaw<{ title: string }[]>`
      SELECT title FROM listings WHERE word_similarity(${'መሰርስሪያ'}, title) > 0.3`;
    expect(rows.map((r) => r.title)).toEqual(['የኤሌክትሪክ መሰርሰሪያ']);
  });
});
