import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { addMember, signUp, type TestAccount } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { fakeStorage } from './utils/fake-storage.js';
import { resetDatabase } from './utils/test-database.js';

const t = (en: string, am?: string) => ({
  en: { name: en },
  ...(am && { am: { name: am } }),
});

describe('Listings — Rentals tab (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let communityId: string;
  let owner: TestAccount;
  let neighbor: TestAccount;
  let moderator: TestAccount;
  let tools: string;
  let powerTools: string;
  let dishes: string;
  const http = () => request(app.getHttpServer());
  const base = () => `/api/v1/communities/${communityId}/listings`;

  const create = (account: TestAccount, body: object = {}) =>
    http()
      .post(base())
      .set('Authorization', account.auth)
      .send({
        title: 'Electric drill',
        categoryId: powerTools,
        pricing: { type: 'PAID', amountMinor: 30000, period: 'DAY' },
        ...body,
      });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);

    communityId = (
      await prisma.community.create({
        data: { name: 'Bole', slug: 'bole-listings' },
      })
    ).id;
    owner = await signUp(app, prisma);
    neighbor = await signUp(app, prisma);
    moderator = await signUp(app, prisma);
    await addMember(prisma, communityId, owner.id);
    await addMember(prisma, communityId, neighbor.id);
    await addMember(prisma, communityId, moderator.id, 'MODERATOR');

    tools = (
      await prisma.category.create({
        data: {
          slug: 'tools-l',
          scope: 'RENTAL',
          translations: t('Tools', 'መሳሪያዎች'),
        },
      })
    ).id;
    powerTools = (
      await prisma.category.create({
        data: {
          slug: 'power-tools-l',
          scope: 'RENTAL',
          parentId: tools,
          translations: t('Power tools'),
        },
      })
    ).id;
    dishes = (
      await prisma.category.create({
        data: { slug: 'dishes-l', scope: 'SHARE', translations: t('Dishes') },
      })
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('create and view', () => {
    it('creates a paid listing in the community currency, price visible up front', async () => {
      const res = await create(owner, {
        description: 'Bosch, 650 W',
        depositMinor: 100000,
        pickupNotes: 'Evenings after 6',
      }).expect(201);
      expect(res.body).toMatchObject({
        title: 'Electric drill',
        status: 'ACTIVE',
        pricing: {
          type: 'PAID',
          amountMinor: 30000,
          currency: 'ETB',
          period: 'DAY',
        },
        depositMinor: 100000,
        category: { id: powerTools, name: 'Power tools' },
        owner: { id: owner.id },
        photos: [],
        language: 'en',
      });

      const view = await http()
        .get(`${base()}/${res.body.id}`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(view.body.pricing).toEqual(res.body.pricing);
    });

    it('creates free listings, with or without a deposit', async () => {
      const free = await create(owner, {
        title: 'Ladder',
        pricing: { type: 'FREE' },
      }).expect(201);
      expect(free.body).toMatchObject({
        pricing: { type: 'FREE' },
        currency: null,
      });

      const withDeposit = await create(owner, {
        title: 'Generator',
        pricing: { type: 'FREE' },
        depositMinor: 500000,
      }).expect(201);
      expect(withDeposit.body).toMatchObject({
        depositMinor: 500000,
        currency: 'ETB',
      });
    });

    it('validates pricing and the category tab', async () => {
      const noPeriod = await create(owner, {
        pricing: { type: 'PAID', amountMinor: 100 },
      }).expect(400);
      expect(noPeriod.body.code).toBe('VALIDATION_FAILED');

      await create(owner, {
        pricing: { type: 'FREE', amountMinor: 100 },
      }).expect(400);

      const shareCategory = await create(owner, { categoryId: dishes }).expect(
        422,
      );
      expect(shareCategory.body).toMatchObject({
        code: 'CATEGORY_NOT_USABLE',
        params: { reason: 'scope', tab: 'RENTAL' },
      });
    });

    it('requires an active membership', async () => {
      const outsider = await signUp(app, prisma);
      const res = await create(outsider).expect(403);
      expect(res.body.code).toBe('NOT_COMMUNITY_MEMBER');
      await http().get(base()).set('Authorization', outsider.auth).expect(403);
    });

    it('keeps drafts private to the owner', async () => {
      const draft = await create(owner, {
        title: 'Secret draft',
        status: 'DRAFT',
      }).expect(201);
      await http()
        .get(`${base()}/${draft.body.id}`)
        .set('Authorization', neighbor.auth)
        .expect(404);
      await http()
        .get(`${base()}/${draft.body.id}`)
        .set('Authorization', owner.auth)
        .expect(200);

      const mine = await http()
        .get(`${base()}?owner=me`)
        .set('Authorization', owner.auth)
        .expect(200);
      expect(mine.body.items.map((l: { title: string }) => l.title)).toContain(
        'Secret draft',
      );
      const browse = await http()
        .get(base())
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(
        browse.body.items.map((l: { title: string }) => l.title),
      ).not.toContain('Secret draft');
    });
  });

  describe('browse and search', () => {
    beforeAll(async () => {
      await create(neighbor, {
        title: 'Hammer drill',
        pricing: { type: 'PAID', amountMinor: 40000, period: 'DAY' },
      }).expect(201);
      await create(neighbor, {
        title: 'ሀመር ድሪል መሰርሰሪያ',
        pricing: { type: 'PAID', amountMinor: 20000, period: 'DAY' },
      }).expect(201);
      await create(neighbor, {
        title: 'Extension ladder',
        categoryId: tools,
        pricing: { type: 'FREE' },
      }).expect(201);
    });

    const titles = async (query: string) =>
      (
        await http()
          .get(`${base()}?${query}`)
          .set('Authorization', neighbor.auth)
          .expect(200)
      ).body.items.map((l: { title: string }) => l.title);

    it('searches titles in English (typo-tolerant) and Amharic', async () => {
      expect(await titles('q=drill')).toEqual(
        expect.arrayContaining(['Electric drill', 'Hammer drill']),
      );
      expect(await titles('q=dril')).toEqual(
        expect.arrayContaining(['Hammer drill']),
      );
      expect(await titles(`q=${encodeURIComponent('መሰርሰሪያ')}`)).toEqual([
        'ሀመር ድሪል መሰርሰሪያ',
      ]);
      expect(await titles('q=ladder')).toEqual(
        expect.arrayContaining(['Extension ladder']),
      );
    });

    it('filters by category (incl. subcategories), price and pricing type', async () => {
      const inTools = await titles(`categoryId=${tools}`);
      expect(inTools).toEqual(
        expect.arrayContaining(['Extension ladder', 'Hammer drill']),
      );

      const cheap = await titles('maxPriceMinor=25000');
      expect(cheap).toEqual(['ሀመር ድሪል መሰርሰሪያ']);

      const free = await titles('pricing=FREE');
      expect(free).toEqual(
        expect.arrayContaining(['Extension ladder', 'Ladder']),
      );
      expect(free).not.toContain('Hammer drill');
    });

    it('paginates newest first with a cursor', async () => {
      const first = await http()
        .get(`${base()}?limit=2`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(first.body.items).toHaveLength(2);
      const second = await http()
        .get(`${base()}?limit=2&cursor=${first.body.nextCursor}`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      const firstIds = first.body.items.map((l: { id: string }) => l.id);
      for (const item of second.body.items)
        expect(firstIds).not.toContain(item.id);
      expect(first.body.items[0].id > first.body.items[1].id).toBe(true);
    });
  });

  describe('editing and moderation', () => {
    it('lets the owner edit everything, others nothing', async () => {
      const listing = await create(owner, { title: 'Jigsaw' }).expect(201);
      const edited = await http()
        .patch(`${base()}/${listing.body.id}`)
        .set('Authorization', owner.auth)
        .send({
          title: 'Jigsaw (Makita)',
          pricing: { type: 'PAID', amountMinor: 5000, period: 'HOUR' },
        })
        .expect(200);
      expect(edited.body).toMatchObject({
        title: 'Jigsaw (Makita)',
        pricing: { amountMinor: 5000, period: 'HOUR', currency: 'ETB' },
      });

      const hijack = await http()
        .patch(`${base()}/${listing.body.id}`)
        .set('Authorization', neighbor.auth)
        .send({ title: 'Mine now' })
        .expect(403);
      expect(hijack.body.code).toBe('NOT_LISTING_OWNER');
      await http()
        .delete(`${base()}/${listing.body.id}`)
        .set('Authorization', neighbor.auth)
        .expect(403);
    });

    it('lets moderators pause or remove, but not edit content (audited)', async () => {
      const listing = await create(owner, {
        title: 'Questionable item',
      }).expect(201);
      await http()
        .patch(`${base()}/${listing.body.id}`)
        .set('Authorization', moderator.auth)
        .send({ title: 'Edited by mod' })
        .expect(403);
      await http()
        .patch(`${base()}/${listing.body.id}`)
        .set('Authorization', moderator.auth)
        .send({ status: 'PAUSED' })
        .expect(200);
      await http()
        .delete(`${base()}/${listing.body.id}`)
        .set('Authorization', moderator.auth)
        .expect(204);
      await http()
        .get(`${base()}/${listing.body.id}`)
        .set('Authorization', owner.auth)
        .expect(404);

      const actions = await prisma.auditLog.findMany({
        where: { entityId: listing.body.id },
        select: { action: true, actorId: true },
      });
      expect(actions).toEqual(
        expect.arrayContaining([
          { action: 'listing.moderated', actorId: moderator.id },
          { action: 'listing.removed', actorId: moderator.id },
        ]),
      );
    });
  });

  describe('photos', () => {
    let listingId: string;
    const photos = () => `${base()}/${listingId}/photos`;

    beforeAll(async () => {
      listingId = (await create(owner, { title: 'Camera' }).expect(201)).body
        .id;
    });

    /** Requests a URL, simulates the PUT, confirms; expects 201. */
    async function uploadPhoto(account = owner) {
      const url = await http()
        .post(`${photos()}/upload-url`)
        .set('Authorization', account.auth)
        .send({ contentType: 'image/jpeg', contentLength: 120_000 })
        .expect(201);
      fakeStorage.simulateUpload(url.body.key);
      return http()
        .post(photos())
        .set('Authorization', account.auth)
        .send({ key: url.body.key })
        .expect(201);
    }

    it('uploads via a signed URL, confirms, and shows signed photo URLs', async () => {
      const url = await http()
        .post(`${photos()}/upload-url`)
        .set('Authorization', owner.auth)
        .send({ contentType: 'image/jpeg', contentLength: 120_000 })
        .expect(201);
      expect(url.body).toMatchObject({
        key: expect.stringMatching(
          new RegExp(`^listings/${listingId}/[0-9a-f-]{36}\\.jpg$`),
        ),
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '120000' },
      });

      // Confirming before the file is uploaded fails.
      const early = await http()
        .post(photos())
        .set('Authorization', owner.auth)
        .send({ key: url.body.key })
        .expect(422);
      expect(early.body.code).toBe('UPLOAD_NOT_FOUND');

      fakeStorage.simulateUpload(url.body.key);
      const confirmed = await http()
        .post(photos())
        .set('Authorization', owner.auth)
        .send({ key: url.body.key })
        .expect(201);
      expect(confirmed.body).toMatchObject({
        sortOrder: 0,
        url: expect.stringContaining(url.body.key),
      });

      // Confirming twice is harmless.
      const again = await http()
        .post(photos())
        .set('Authorization', owner.auth)
        .send({ key: url.body.key })
        .expect(201);
      expect(again.body.id).toBe(confirmed.body.id);

      const detail = await http()
        .get(`${base()}/${listingId}`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(detail.body.photos).toHaveLength(1);
      const list = await http()
        .get(`${base()}?q=Camera`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(list.body.items[0].coverPhotoUrl).toContain(url.body.key);
    });

    it('rejects wrong types, oversized files and foreign keys', async () => {
      await http()
        .post(`${photos()}/upload-url`)
        .set('Authorization', owner.auth)
        .send({ contentType: 'application/pdf', contentLength: 1000 })
        .expect(400);
      await http()
        .post(`${photos()}/upload-url`)
        .set('Authorization', owner.auth)
        .send({ contentType: 'image/png', contentLength: 50 * 1024 * 1024 })
        .expect(400);

      // A key belonging to another listing can't be attached here.
      const other = (await create(neighbor, { title: 'Other' }).expect(201))
        .body.id;
      const foreignKey = `listings/${other}/0198c0de-0000-7000-8000-000000000000.jpg`;
      fakeStorage.simulateUpload(foreignKey);
      await http()
        .post(photos())
        .set('Authorization', owner.auth)
        .send({ key: foreignKey })
        .expect(422);

      // A file larger than allowed (if a client cheated) is refused and deleted.
      const url = await http()
        .post(`${photos()}/upload-url`)
        .set('Authorization', owner.auth)
        .send({ contentType: 'image/webp', contentLength: 1000 })
        .expect(201);
      fakeStorage.simulateUpload(url.body.key, 20 * 1024 * 1024);
      const tooBig = await http()
        .post(photos())
        .set('Authorization', owner.auth)
        .send({ key: url.body.key })
        .expect(422);
      expect(tooBig.body.code).toBe('UPLOAD_TOO_LARGE');
      expect(fakeStorage.objects.has(url.body.key)).toBe(false);
    });

    it('only the owner uploads', async () => {
      const res = await http()
        .post(`${photos()}/upload-url`)
        .set('Authorization', neighbor.auth)
        .send({ contentType: 'image/jpeg', contentLength: 1000 })
        .expect(403);
      expect(res.body.code).toBe('NOT_LISTING_OWNER');
    });

    it('reorders, deletes, and caps photos at 8', async () => {
      const second = (await uploadPhoto()).body.id;
      const detail = await http()
        .get(`${base()}/${listingId}`)
        .set('Authorization', owner.auth)
        .expect(200);
      const ids = detail.body.photos.map((p: { id: string }) => p.id);

      await http()
        .put(`${photos()}/order`)
        .set('Authorization', owner.auth)
        .send({ photoIds: [...ids].reverse() })
        .expect(200);
      const reordered = await http()
        .get(`${base()}/${listingId}`)
        .set('Authorization', owner.auth)
        .expect(200);
      expect(reordered.body.photos[0].id).toBe(second);

      await http()
        .put(`${photos()}/order`)
        .set('Authorization', owner.auth)
        .send({ photoIds: [second] })
        .expect(400);

      for (let i = ids.length; i < 8; i++) await uploadPhoto();
      const limit = await http()
        .post(`${photos()}/upload-url`)
        .set('Authorization', owner.auth)
        .send({ contentType: 'image/jpeg', contentLength: 1000 })
        .expect(409);
      expect(limit.body).toMatchObject({
        code: 'PHOTO_LIMIT_REACHED',
        params: { max: 8 },
      });

      const photo = await prisma.listingPhoto.findUniqueOrThrow({
        where: { id: second },
      });
      await http()
        .delete(`${photos()}/${second}`)
        .set('Authorization', owner.auth)
        .expect(204);
      expect(fakeStorage.objects.has(photo.storageKey)).toBe(false);
    });
  });

  describe('blocked dates', () => {
    const day = 24 * 60 * 60 * 1000;
    const at = (days: number) =>
      new Date(Date.now() + days * day).toISOString();

    it('blocks dates, rejects overlaps, and hides blocked listings for that window', async () => {
      const listing = (
        await create(owner, { title: 'Tent for weekend' }).expect(201)
      ).body.id;
      const blocked = await http()
        .post(`${base()}/${listing}/blocked-periods`)
        .set('Authorization', owner.auth)
        .send({ startsAt: at(10), endsAt: at(12), reason: 'Family wedding' })
        .expect(201);

      const overlap = await http()
        .post(`${base()}/${listing}/blocked-periods`)
        .set('Authorization', owner.auth)
        .send({ startsAt: at(11), endsAt: at(13) })
        .expect(409);
      expect(overlap.body.code).toBe('BLOCKED_PERIOD_OVERLAP');

      await http()
        .post(`${base()}/${listing}/blocked-periods`)
        .set('Authorization', owner.auth)
        .send({ startsAt: at(5), endsAt: at(4) })
        .expect(400);

      const window = (from: number, to: number) =>
        http()
          .get(
            `${base()}?q=Tent&availableFrom=${encodeURIComponent(at(from))}&availableTo=${encodeURIComponent(at(to))}`,
          )
          .set('Authorization', neighbor.auth)
          .expect(200);
      expect((await window(11, 11.5)).body.items).toHaveLength(0);
      expect((await window(20, 21)).body.items).toHaveLength(1);

      const detail = await http()
        .get(`${base()}/${listing}`)
        .set('Authorization', neighbor.auth)
        .expect(200);
      expect(detail.body.blockedPeriods).toEqual([
        expect.objectContaining({
          id: blocked.body.id,
          reason: 'Family wedding',
        }),
      ]);

      await http()
        .delete(`${base()}/${listing}/blocked-periods/${blocked.body.id}`)
        .set('Authorization', owner.auth)
        .expect(204);
      expect((await window(11, 11.5)).body.items).toHaveLength(1);
    });
  });

  describe('proof of residence (membership application)', () => {
    it('lets a pending applicant attach a document that only admins can open', async () => {
      const applicant = await signUp(app, prisma);
      const admin = await signUp(app, prisma);
      await addMember(prisma, communityId, admin.id, 'ADMIN');
      const membershipsBase = `/api/v1/communities/${communityId}/memberships`;

      await http()
        .post(membershipsBase)
        .set('Authorization', applicant.auth)
        .send({ addressLine: 'Bole, House 7' })
        .expect(201);
      const url = await http()
        .post(`${membershipsBase}/me/proof/upload-url`)
        .set('Authorization', applicant.auth)
        .send({ contentType: 'application/pdf', contentLength: 200_000 })
        .expect(201);
      fakeStorage.simulateUpload(url.body.key);
      const mine = await http()
        .post(`${membershipsBase}/me/proof`)
        .set('Authorization', applicant.auth)
        .send({ key: url.body.key })
        .expect(201);
      expect(mine.body).toMatchObject({ status: 'PENDING', hasProof: true });

      const queue = await http()
        .get(`${membershipsBase}?status=PENDING`)
        .set('Authorization', admin.auth)
        .expect(200);
      const entry = queue.body.items.find(
        (m: { user: { id: string } }) => m.user.id === applicant.id,
      );
      expect(entry.proofUrl).toContain(url.body.key);

      const modView = await http()
        .get(`${membershipsBase}?status=PENDING`)
        .set('Authorization', moderator.auth)
        .expect(200);
      const modEntry = modView.body.items.find(
        (m: { user: { id: string } }) => m.user.id === applicant.id,
      );
      expect(modEntry).not.toHaveProperty('proofUrl');
    });
  });
});
