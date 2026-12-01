import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { CategoriesService } from '../src/modules/catalog/categories.service.js';
import { addMember, signUp, type TestAccount } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { resetDatabase } from './utils/test-database.js';

/** Test fixtures only — real categories/catalog are seeded separately. */
const t = (en: string, am?: string) => ({
  en: { name: en },
  ...(am && { am: { name: am } }),
});

describe('Categories and catalog (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let platformAdmin: TestAccount;
  let user: TestAccount;
  const http = () => request(app.getHttpServer());

  const createGlobal = (body: object) =>
    http()
      .post('/api/v1/admin/categories')
      .set('Authorization', platformAdmin.auth)
      .send(body);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
    platformAdmin = await signUp(app, prisma, { platformRole: 'SUPER_ADMIN' });
    user = await signUp(app, prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('categories', () => {
    let tools: string;
    let kitchen: string;

    beforeAll(async () => {
      tools = (
        await createGlobal({
          slug: 'tools',
          scope: 'RENTAL',
          translations: t('Tools', 'መሳሪያዎች'),
          icon: 'hammer',
        }).expect(201)
      ).body.id;
      kitchen = (
        await createGlobal({
          slug: 'kitchen',
          scope: 'BOTH',
          translations: t('Kitchen', 'ወጥ ቤት'),
          sortOrder: -1,
        }).expect(201)
      ).body.id;
      await createGlobal({
        slug: 'power-tools',
        scope: 'RENTAL',
        parentId: tools,
        translations: t('Power tools'), // no Amharic yet → English fallback
      }).expect(201);
      await createGlobal({
        slug: 'dishes',
        scope: 'SHARE',
        parentId: kitchen,
        translations: t('Dishes', 'ሳህኖች'),
      }).expect(201);
    });

    it('only platform admins manage global categories', async () => {
      const res = await http()
        .post('/api/v1/admin/categories')
        .set('Authorization', user.auth)
        .send({ slug: 'nope', translations: t('Nope') })
        .expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });

    it('returns a localized tree per tab', async () => {
      const rentals = await http()
        .get('/api/v1/categories?scope=RENTAL')
        .set('Authorization', user.auth)
        .expect(200);
      // Kitchen (BOTH) shows on Rentals too, sorted first; Dishes (SHARE) does not.
      expect(rentals.body.map((c: { slug: string }) => c.slug)).toEqual([
        'kitchen',
        'tools',
      ]);
      expect(rentals.body[0].children).toEqual([]);
      expect(rentals.body[1]).toMatchObject({
        name: 'Tools',
        icon: 'hammer',
        children: [expect.objectContaining({ slug: 'power-tools' })],
      });

      const share = await http()
        .get('/api/v1/categories?scope=SHARE')
        .set('Authorization', user.auth)
        .set('Accept-Language', 'am')
        .expect(200);
      expect(share.body).toEqual([
        expect.objectContaining({
          slug: 'kitchen',
          name: 'ወጥ ቤት',
          children: [expect.objectContaining({ name: 'ሳህኖች' })],
        }),
      ]);
    });

    it('falls back to English when a translation is missing', async () => {
      const res = await http()
        .get('/api/v1/categories?scope=RENTAL&lang=am')
        .set('Authorization', user.auth)
        .expect(200);
      const tree = res.body.find((c: { slug: string }) => c.slug === 'tools');
      expect(tree.name).toBe('መሳሪያዎች');
      expect(tree.children[0].name).toBe('Power tools');
    });

    it('validates translations: English is required', async () => {
      const res = await createGlobal({
        slug: 'no-english',
        translations: { am: { name: 'ብቻ' } },
      }).expect(400);
      expect(res.body.details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'translations.en' }),
        ]),
      );
    });

    it('enforces the parent rules', async () => {
      const powerTools = await prisma.category.findUniqueOrThrow({
        where: { slug: 'power-tools' },
      });
      const tooDeep = await createGlobal({
        slug: 'drills',
        scope: 'RENTAL',
        parentId: powerTools.id,
        translations: t('Drills'),
      }).expect(422);
      expect(tooDeep.body).toMatchObject({
        code: 'CATEGORY_INVALID_PARENT',
        params: { reason: 'too_deep' },
      });

      const scope = await createGlobal({
        slug: 'shared-tools',
        scope: 'SHARE',
        parentId: tools,
        translations: t('Shared tools'),
      }).expect(422);
      expect(scope.body.params).toEqual({ reason: 'scope' });

      // Kitchen has a SHARE child: it can't be narrowed to RENTAL.
      const narrow = await http()
        .patch(`/api/v1/admin/categories/${kitchen}`)
        .set('Authorization', platformAdmin.auth)
        .send({ scope: 'RENTAL' })
        .expect(422);
      expect(narrow.body.params).toEqual({ reason: 'children_scope' });

      const dup = await createGlobal({
        slug: 'tools',
        translations: t('Tools again'),
      }).expect(409);
      expect(dup.body.code).toBe('SLUG_TAKEN');
    });

    it('hides inactive categories and their children', async () => {
      const hidden = await createGlobal({
        slug: 'garden',
        scope: 'RENTAL',
        translations: t('Garden'),
      }).expect(201);
      await createGlobal({
        slug: 'mowers',
        scope: 'RENTAL',
        parentId: hidden.body.id,
        translations: t('Mowers'),
      }).expect(201);
      await http()
        .patch(`/api/v1/admin/categories/${hidden.body.id}`)
        .set('Authorization', platformAdmin.auth)
        .send({ isActive: false })
        .expect(200);

      const res = await http()
        .get('/api/v1/categories?scope=RENTAL')
        .set('Authorization', user.auth)
        .expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(/garden|mowers/);

      const admin = await http()
        .get('/api/v1/admin/categories')
        .set('Authorization', platformAdmin.auth)
        .expect(200);
      expect(admin.body.map((c: { slug: string }) => c.slug)).toEqual(
        expect.arrayContaining(['garden', 'mowers']),
      );
    });

    describe('community categories', () => {
      let communityId: string;
      let communityAdmin: TestAccount;

      beforeAll(async () => {
        communityId = (
          await prisma.community.create({
            data: { name: 'Bole', slug: 'bole-catalog' },
          })
        ).id;
        communityAdmin = await signUp(app, prisma);
        await addMember(prisma, communityId, communityAdmin.id, 'ADMIN');
      });

      it('community admins add local categories under global ones', async () => {
        await http()
          .post(`/api/v1/communities/${communityId}/categories`)
          .set('Authorization', communityAdmin.auth)
          .send({
            slug: 'bole-injera-baking',
            scope: 'SHARE',
            parentId: kitchen,
            translations: t('Injera baking', 'እንጀራ መጋገሪያ'),
          })
          .expect(201);

        const withCommunity = await http()
          .get(`/api/v1/categories?scope=SHARE&communityId=${communityId}`)
          .set('Authorization', user.auth)
          .expect(200);
        const kitchenNode = withCommunity.body.find(
          (c: { slug: string }) => c.slug === 'kitchen',
        );
        expect(
          kitchenNode.children.map((c: { slug: string }) => c.slug),
        ).toEqual(expect.arrayContaining(['dishes', 'bole-injera-baking']));

        // Other communities (and the global tree) don't see it.
        const globalOnly = await http()
          .get('/api/v1/categories?scope=SHARE')
          .set('Authorization', user.auth)
          .expect(200);
        expect(JSON.stringify(globalOnly.body)).not.toContain(
          'bole-injera-baking',
        );
      });

      it("can't touch global categories or other communities' ones", async () => {
        await http()
          .patch(`/api/v1/communities/${communityId}/categories/${tools}`)
          .set('Authorization', communityAdmin.auth)
          .send({ isActive: false })
          .expect(404);

        const other = await prisma.community.create({
          data: { name: 'Other', slug: 'other-catalog' },
        });
        const foreign = await prisma.category.create({
          data: {
            slug: 'other-local',
            communityId: other.id,
            translations: t('Other local'),
          },
        });
        const res = await http()
          .post(`/api/v1/communities/${communityId}/categories`)
          .set('Authorization', communityAdmin.auth)
          .send({
            slug: 'bole-child',
            parentId: foreign.id,
            translations: t('Child'),
          })
          .expect(422);
        expect(res.body.params).toEqual({ reason: 'community' });
      });

      it('assertUsable checks activity, community and tab', async () => {
        const categories = app.get(CategoriesService);
        await expect(
          categories.assertUsable(tools, communityId, 'RENTAL'),
        ).resolves.toMatchObject({ slug: 'tools' });
        await expect(
          categories.assertUsable(tools, communityId, 'SHARE'),
        ).rejects.toMatchObject({
          code: 'CATEGORY_NOT_USABLE',
          params: { reason: 'scope', tab: 'SHARE' },
        });
        const foreign = await prisma.category.findUniqueOrThrow({
          where: { slug: 'other-local' },
        });
        await expect(
          categories.assertUsable(foreign.id, communityId, 'RENTAL'),
        ).rejects.toMatchObject({ params: { reason: 'community' } });
      });
    });
  });

  describe('catalog items', () => {
    let drills: string;

    beforeAll(async () => {
      drills = (
        await createGlobal({
          slug: 'drills-catalog',
          scope: 'RENTAL',
          translations: t('Drills', 'መሰርሰሪያዎች'),
        }).expect(201)
      ).body.id;
    });

    const createItem = (body: object) =>
      http()
        .post('/api/v1/admin/catalog-items')
        .set('Authorization', platformAdmin.auth)
        .send({ categoryId: drills, ...body });

    it('creates templates with a suggested price', async () => {
      const res = await createItem({
        slug: 'electric-drill',
        translations: {
          en: { name: 'Electric drill', description: 'Corded, 650 W' },
          am: { name: 'የኤሌክትሪክ መሰርሰሪያ' },
        },
        suggestedPrice: { amountMinor: 15000, currency: 'ETB', period: 'DAY' },
      }).expect(201);
      expect(res.body).toMatchObject({
        slug: 'electric-drill',
        suggestedPrice: { amountMinor: 15000, currency: 'ETB', period: 'DAY' },
        isActive: true,
      });

      const view = await http()
        .get(`/api/v1/catalog-items/${res.body.id}`)
        .set('Authorization', user.auth)
        .set('Accept-Language', 'am')
        .expect(200);
      expect(view.body).toMatchObject({
        name: 'የኤሌክትሪክ መሰርሰሪያ',
        description: 'Corded, 650 W', // Amharic description missing → English
        suggestedPrice: { amountMinor: 15000 },
      });
    });

    it('searches English and Amharic names, typo-tolerant', async () => {
      await createItem({
        slug: 'hammer-drill',
        translations: t('Hammer drill', 'መዶሻ መሰርሰሪያ'),
      }).expect(201);
      await createItem({
        slug: 'ladder-x',
        translations: t('Extension ladder', 'መሰላል'),
      }).expect(201);

      const search = async (q: string) =>
        (
          await http()
            .get(`/api/v1/catalog-items?q=${encodeURIComponent(q)}`)
            .set('Authorization', user.auth)
            .expect(200)
        ).body.items.map((i: { slug: string }) => i.slug);

      expect(await search('drill')).toEqual(
        expect.arrayContaining(['electric-drill', 'hammer-drill']),
      );
      expect(await search('drill')).not.toContain('ladder-x');
      expect(await search('መሰላል')).toEqual(['ladder-x']);
      expect(await search('ladde')).toEqual(['ladder-x']);
      // Partly typed Amharic word (substring match).
      expect(await search('መሰርሰ')).toEqual(
        expect.arrayContaining(['electric-drill', 'hammer-drill']),
      );
    });

    it('filters by category (a parent includes its children)', async () => {
      const res = await http()
        .get(`/api/v1/catalog-items?categoryId=${drills}&limit=2`)
        .set('Authorization', user.auth)
        .expect(200);
      expect(res.body.items).toHaveLength(2);
      expect(res.body.nextCursor).toEqual(expect.any(String));
    });

    it('hides inactive templates from members', async () => {
      const item = await createItem({
        slug: 'old-drill',
        translations: t('Old drill'),
      }).expect(201);
      await http()
        .patch(`/api/v1/admin/catalog-items/${item.body.id}`)
        .set('Authorization', platformAdmin.auth)
        .send({ isActive: false, suggestedPrice: null })
        .expect(200);
      await http()
        .get(`/api/v1/catalog-items/${item.body.id}`)
        .set('Authorization', user.auth)
        .expect(404);
    });

    it('rejects invalid prices and community categories', async () => {
      await createItem({
        slug: 'bad-price',
        translations: t('Bad'),
        suggestedPrice: { amountMinor: -5, currency: 'etb', period: 'YEAR' },
      }).expect(400);

      const community = await prisma.community.create({
        data: { name: 'C', slug: 'catalog-community' },
      });
      const local = await prisma.category.create({
        data: {
          slug: 'local-only',
          communityId: community.id,
          translations: t('Local'),
        },
      });
      const res = await createItem({
        slug: 'local-item',
        categoryId: local.id,
        translations: t('Local item'),
      }).expect(422);
      expect(res.body).toMatchObject({
        code: 'CATEGORY_NOT_USABLE',
        params: { reason: 'community' },
      });
    });
  });
});
