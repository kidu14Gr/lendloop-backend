import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { PrismaService } from '../src/infra/prisma/prisma.service.js';
import { LoansService } from '../src/modules/loans/loans.service.js';
import { addMember, signUp, type TestAccount } from './utils/accounts.js';
import { createTestApp } from './utils/create-test-app.js';
import { resetDatabase } from './utils/test-database.js';

const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();

describe('Rental loans, payments and reviews (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let communityId: string;
  let categoryId: string;
  let lender: TestAccount;
  let borrower: TestAccount;
  let borrower2: TestAccount;
  let moderator: TestAccount;
  const http = () => request(app.getHttpServer());

  async function createListing(body: object = {}) {
    const res = await http()
      .post(`/api/v1/communities/${communityId}/listings`)
      .set('Authorization', lender.auth)
      .send({
        title: 'Electric drill',
        categoryId,
        pricing: { type: 'PAID', amountMinor: 30000, period: 'DAY' },
        depositMinor: 100000,
        ...body,
      })
      .expect(201);
    return res.body.id as string;
  }

  const requestLoan = (
    account: TestAccount,
    listingId: string,
    body: object = {},
  ) =>
    http()
      .post(`/api/v1/communities/${communityId}/listings/${listingId}/loans`)
      .set('Authorization', account.auth)
      .send({ startsAt: at(1), endsAt: at(4), ...body });

  const act = (
    account: TestAccount,
    loanId: string,
    action: string,
    body: object = {},
  ) =>
    http()
      .post(`/api/v1/loans/${loanId}/${action}`)
      .set('Authorization', account.auth)
      .send(body);

  /** Request + approve + pickup + return. */
  async function returnedLoan(
    listingId: string,
    account = borrower,
    days: [number, number] = [1, 2],
  ) {
    const loan = (
      await requestLoan(account, listingId, {
        startsAt: at(days[0]),
        endsAt: at(days[1]),
      }).expect(201)
    ).body.id;
    await act(lender, loan, 'approve').expect(200);
    await act(lender, loan, 'pickup').expect(200);
    await act(lender, loan, 'return').expect(200);
    return loan as string;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
    communityId = (
      await prisma.community.create({
        data: { name: 'Bole', slug: 'bole-loans' },
      })
    ).id;
    categoryId = (
      await prisma.category.create({
        data: {
          slug: 'tools-loans',
          scope: 'RENTAL',
          translations: { en: { name: 'Tools' } },
        },
      })
    ).id;
    lender = await signUp(app, prisma);
    borrower = await signUp(app, prisma);
    borrower2 = await signUp(app, prisma);
    moderator = await signUp(app, prisma);
    for (const account of [lender, borrower, borrower2])
      await addMember(prisma, communityId, account.id);
    await addMember(prisma, communityId, moderator.id, 'MODERATOR');
    await prisma.user.update({
      where: { id: lender.id },
      data: { phone: '+251911000001' },
    });
    await prisma.user.update({
      where: { id: borrower.id },
      data: { phone: '+251911000002' },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  describe('requesting', () => {
    it('quotes the total from the price before the owner decides', async () => {
      const listing = await createListing();
      const res = await requestLoan(borrower, listing, {
        message: 'For the weekend',
      }).expect(201);
      expect(res.body).toMatchObject({
        status: 'REQUESTED',
        myRole: 'borrower',
        allowedActions: ['cancel'],
        pricing: {
          type: 'PAID',
          amountMinor: 30000,
          period: 'DAY',
          currency: 'ETB',
        },
        totalMinor: 90000, // 3 days
        depositMinor: 100000,
        paymentStatus: 'NOT_REQUIRED',
        borrowerMessage: 'For the weekend',
        counterpartPhone: null, // not shared before approval
      });
      expect(res.body.events).toEqual([
        expect.objectContaining({ fromStatus: null, toStatus: 'REQUESTED' }),
      ]);

      const asLender = await http()
        .get(`/api/v1/loans/${res.body.id}`)
        .set('Authorization', lender.auth)
        .expect(200);
      expect(asLender.body).toMatchObject({
        myRole: 'lender',
        allowedActions: ['approve', 'reject'],
      });
    });

    it('keeps the quoted price when the owner changes the listing later', async () => {
      const listing = await createListing();
      const loan = (await requestLoan(borrower, listing).expect(201)).body.id;
      await http()
        .patch(`/api/v1/communities/${communityId}/listings/${listing}`)
        .set('Authorization', lender.auth)
        .send({ pricing: { type: 'PAID', amountMinor: 99000, period: 'DAY' } })
        .expect(200);
      const res = await act(lender, loan, 'approve').expect(200);
      expect(res.body).toMatchObject({
        totalMinor: 90000,
        paymentStatus: 'PENDING',
      });
    });

    it('refuses invalid requests', async () => {
      const listing = await createListing();
      const own = await requestLoan(lender, listing).expect(409);
      expect(own.body.code).toBe('LOAN_OWN_LISTING');
      await requestLoan(borrower, listing, {
        startsAt: at(-2),
        endsAt: at(1),
      }).expect(400);
      await requestLoan(borrower, listing, { quantity: 2 }).expect(400);
      await requestLoan(borrower, listing, {
        startsAt: at(1),
        endsAt: at(120),
      }).expect(400);

      await requestLoan(borrower, listing).expect(201);
      const dup = await requestLoan(borrower, listing, {
        startsAt: at(2),
        endsAt: at(3),
      }).expect(409);
      expect(dup.body.code).toBe('LOAN_DUPLICATE_REQUEST');

      await http()
        .patch(`/api/v1/communities/${communityId}/listings/${listing}`)
        .set('Authorization', lender.auth)
        .send({ status: 'PAUSED' })
        .expect(200);
      const paused = await requestLoan(borrower2, listing).expect(409);
      expect(paused.body.code).toBe('LISTING_NOT_AVAILABLE');

      const outsider = await signUp(app, prisma);
      await requestLoan(outsider, await createListing()).expect(403);
    });
  });

  describe('no double-booking', () => {
    it('approves the first of two overlapping requests and refuses the second', async () => {
      const listing = await createListing();
      const first = (await requestLoan(borrower, listing).expect(201)).body.id;
      const second = (
        await requestLoan(borrower2, listing, {
          startsAt: at(2),
          endsAt: at(5),
        }).expect(201)
      ).body.id;

      await act(lender, first, 'approve').expect(200);
      const refused = await act(lender, second, 'approve').expect(409);
      expect(refused.body).toMatchObject({
        code: 'LISTING_UNAVAILABLE_FOR_DATES',
        params: { reason: 'booked', available: 0 },
      });

      // New requests for booked dates fail fast; other dates are fine.
      await requestLoan(borrower2, listing, {
        startsAt: at(3),
        endsAt: at(3.5),
      }).expect(409);
      await requestLoan(borrower2, listing, {
        startsAt: at(10),
        endsAt: at(11),
      }).expect(201);
    });

    it('lets only one of two simultaneous approvals win', async () => {
      const listing = await createListing();
      const a = (await requestLoan(borrower, listing).expect(201)).body.id;
      const b = (await requestLoan(borrower2, listing).expect(201)).body.id;
      const results = await Promise.all([
        act(lender, a, 'approve'),
        act(lender, b, 'approve'),
      ]);
      expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([
        200, 409,
      ]);
    });

    it('shares multi-unit items until they run out', async () => {
      const chairs = await createListing({
        title: 'Plastic chairs',
        quantity: 10,
        pricing: { type: 'PAID', amountMinor: 1500, period: 'DAY' },
        depositMinor: null,
      });
      const big = (
        await requestLoan(borrower, chairs, { quantity: 6 }).expect(201)
      ).body;
      expect(big.totalMinor).toBe(1500 * 3 * 6);
      const other = (
        await requestLoan(borrower2, chairs, { quantity: 6 }).expect(201)
      ).body.id;
      await act(lender, big.id, 'approve').expect(200);
      const refused = await act(lender, other, 'approve').expect(409);
      expect(refused.body.params).toEqual({ reason: 'booked', available: 4 });
      // borrower2 withdraws the 6-chair request and asks for the 4 still free.
      await act(borrower2, other, 'cancel').expect(200);
      await requestLoan(borrower2, chairs, {
        quantity: 4,
        startsAt: at(2),
        endsAt: at(3),
      }).expect(201);
    });

    it('respects blocked dates and shows a calendar', async () => {
      const listing = await createListing();
      await http()
        .post(
          `/api/v1/communities/${communityId}/listings/${listing}/blocked-periods`,
        )
        .set('Authorization', lender.auth)
        .send({ startsAt: at(20), endsAt: at(22) })
        .expect(201);
      const blocked = await requestLoan(borrower, listing, {
        startsAt: at(21),
        endsAt: at(23),
      }).expect(409);
      expect(blocked.body.params).toEqual({ reason: 'blocked', available: 0 });

      const loan = (await requestLoan(borrower, listing).expect(201)).body.id;
      await act(lender, loan, 'approve').expect(200);
      const calendar = await http()
        .get(
          `/api/v1/communities/${communityId}/listings/${listing}/availability`,
        )
        .set('Authorization', borrower2.auth)
        .expect(200);
      expect(calendar.body).toMatchObject({ quantity: 1 });
      expect(calendar.body.blocked).toHaveLength(1);
      expect(calendar.body.booked).toEqual([
        expect.objectContaining({ quantity: 1 }),
      ]);

      // Browse hides it for the booked window, shows it for free dates.
      const search = (from: number, to: number) =>
        http()
          .get(
            `/api/v1/communities/${communityId}/listings?availableFrom=${encodeURIComponent(at(from))}&availableTo=${encodeURIComponent(at(to))}`,
          )
          .set('Authorization', borrower2.auth)
          .expect(200);
      const ids = async (from: number, to: number) =>
        (await search(from, to)).body.items.map((l: { id: string }) => l.id);
      expect(await ids(2, 3)).not.toContain(listing);
      expect(await ids(40, 41)).toContain(listing);
    });
  });

  describe('lifecycle', () => {
    it('runs approve → pickup → overdue → return with a history', async () => {
      const listing = await createListing();
      const loan = (await requestLoan(borrower, listing).expect(201)).body.id;

      const approved = await act(lender, loan, 'approve', {
        note: 'Pick up after 6pm',
      }).expect(200);
      expect(approved.body).toMatchObject({
        status: 'APPROVED',
        counterpartPhone: '+251911000002',
        allowedActions: ['cancel', 'pickup'],
      });
      const borrowerView = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(borrowerView.body.counterpartPhone).toBe('+251911000001');

      const wrongSide = await act(borrower, loan, 'pickup').expect(409);
      expect(wrongSide.body).toMatchObject({
        code: 'LOAN_INVALID_TRANSITION',
        params: { action: 'pickup', status: 'APPROVED', role: 'borrower' },
      });
      await act(lender, loan, 'pickup').expect(200);

      const changed = await app
        .get(LoansService)
        .markOverdue(new Date(Date.now() + 10 * DAY));
      expect(changed).toBeGreaterThanOrEqual(1);
      const overdue = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', lender.auth)
        .expect(200);
      expect(overdue.body.status).toBe('OVERDUE');

      const returned = await act(lender, loan, 'return').expect(200);
      expect(returned.body.status).toBe('RETURNED');
      expect(
        returned.body.events.map((e: { toStatus: string }) => e.toStatus),
      ).toEqual(['REQUESTED', 'APPROVED', 'PICKED_UP', 'OVERDUE', 'RETURNED']);
      expect(returned.body.events[3].actor).toBeNull(); // system
      expect(returned.body.events[1].note).toBe('Pick up after 6pm');
    });

    it('cancels and rejects within the rules', async () => {
      const listing = await createListing();
      const a = (await requestLoan(borrower, listing).expect(201)).body.id;
      await act(lender, a, 'cancel').expect(409); // owner rejects, not cancels
      const rejected = await act(lender, a, 'reject', {
        reason: 'Away that week',
      }).expect(200);
      expect(rejected.body).toMatchObject({
        status: 'REJECTED',
        rejectionReason: 'Away that week',
      });

      const b = (
        await requestLoan(borrower, listing, {
          startsAt: at(30),
          endsAt: at(31),
        }).expect(201)
      ).body.id;
      await act(lender, b, 'approve').expect(200);
      await act(borrower, b, 'cancel').expect(200);
    });

    it('keeps loans private to the parties and moderators', async () => {
      const loan = (
        await requestLoan(borrower, await createListing()).expect(201)
      ).body.id;
      await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', borrower2.auth)
        .expect(404);
      const mod = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', moderator.auth)
        .expect(200);
      expect(mod.body).toMatchObject({
        myRole: 'moderator',
        allowedActions: [],
        counterpartPhone: null,
      });
      await act(moderator, loan, 'approve').expect(409);
    });

    it('lists my loans by role and state', async () => {
      const mine = await http()
        .get('/api/v1/loans?role=lender&state=open')
        .set('Authorization', lender.auth)
        .expect(200);
      expect(mine.body.items.length).toBeGreaterThan(0);
      for (const loan of mine.body.items) {
        expect(loan.myRole).toBe('lender');
        expect([
          'REQUESTED',
          'APPROVED',
          'PICKED_UP',
          'OVERDUE',
          'DISPUTED',
        ]).toContain(loan.status);
      }
      const borrowed = await http()
        .get('/api/v1/loans?role=borrower')
        .set('Authorization', borrower.auth)
        .expect(200);
      for (const loan of borrowed.body.items)
        expect(loan.borrower.id).toBe(borrower.id);
    });

    it('blocks deleting a listing with active loans', async () => {
      const listing = await createListing();
      const loan = (await requestLoan(borrower, listing).expect(201)).body.id;
      await act(lender, loan, 'approve').expect(200);
      const res = await http()
        .delete(`/api/v1/communities/${communityId}/listings/${listing}`)
        .set('Authorization', lender.auth)
        .expect(409);
      expect(res.body).toMatchObject({
        code: 'LISTING_HAS_ACTIVE_LOANS',
        params: { count: 1 },
      });
    });
  });

  describe('extending the due date', () => {
    const extend = (account: TestAccount, loanId: string, body: object) =>
      act(account, loanId, 'extension', body);

    it('borrower asks, lender approves: due date moves and the total is re-priced', async () => {
      const listing = await createListing();
      const loan = (
        await requestLoan(borrower, listing, {
          startsAt: at(1),
          endsAt: at(2),
        }).expect(201)
      ).body.id;
      await act(lender, loan, 'approve').expect(200);
      await act(lender, loan, 'pickup').expect(200);
      await http()
        .post(`/api/v1/loans/${loan}/payments`)
        .set('Authorization', lender.auth)
        .send({ amountMinor: 30000 })
        .expect(201);

      await extend(lender, loan, { endsAt: at(4) }).expect(409);
      await extend(borrower, loan, { endsAt: at(1.5) }).expect(400);
      const asked = await extend(borrower, loan, {
        endsAt: at(4),
        note: 'Rain delayed the trip',
      }).expect(200);
      expect(asked.body.extensionRequest).toMatchObject({
        note: 'Rain delayed the trip',
      });
      const lenderNote = await prisma.notification.findFirst({
        where: { userId: lender.id, type: 'loan.extension_requested' },
        orderBy: { createdAt: 'desc' },
      });
      expect(lenderNote).toBeTruthy();

      await act(borrower, loan, 'extension/approve').expect(409);
      const approved = await act(lender, loan, 'extension/approve').expect(200);
      expect(approved.body).toMatchObject({
        status: 'PICKED_UP',
        extensionRequest: null,
        totalMinor: 90000, // now 3 days
        amountPaidMinor: 30000,
        paymentStatus: 'PENDING',
      });
      expect(new Date(approved.body.endsAt).getTime()).toBe(
        new Date(asked.body.extensionRequest.endsAt).getTime(),
      );
      // Nothing pending any more.
      await act(lender, loan, 'extension/approve').expect(409);
    });

    it('declining keeps the due date; extra days must be free', async () => {
      const listing = await createListing();
      const first = (
        await requestLoan(borrower, listing, {
          startsAt: at(1),
          endsAt: at(2),
        }).expect(201)
      ).body.id;
      await act(lender, first, 'approve').expect(200);
      const next = (
        await requestLoan(borrower2, listing, {
          startsAt: at(3),
          endsAt: at(4),
        }).expect(201)
      ).body.id;
      await act(lender, next, 'approve').expect(200);

      const before = (
        await extend(borrower, first, { endsAt: at(5) }).expect(200)
      ).body.endsAt;
      const busy = await act(lender, first, 'extension/approve').expect(409);
      expect(busy.body.code).toBe('LISTING_UNAVAILABLE_FOR_DATES');

      const declined = await act(lender, first, 'extension/decline', {
        reason: 'Someone else has it next',
      }).expect(200);
      expect(declined.body).toMatchObject({
        extensionRequest: null,
        endsAt: before,
      });
      expect(declined.body.events.at(-1)).toMatchObject({
        kind: 'extension_declined',
        note: 'Someone else has it next',
      });
    });

    it('approving an overdue loan puts it back to picked up', async () => {
      const listing = await createListing();
      const loan = (
        await requestLoan(borrower, listing, {
          startsAt: at(0.01),
          endsAt: at(0.5),
        }).expect(201)
      ).body.id;
      await act(lender, loan, 'approve').expect(200);
      await act(lender, loan, 'pickup').expect(200);
      await app.get(LoansService).markOverdue(new Date(Date.now() + DAY));
      await extend(borrower, loan, { endsAt: at(2) }).expect(200);
      const res = await act(lender, loan, 'extension/approve').expect(200);
      expect(res.body.status).toBe('PICKED_UP');
    });
  });

  describe('payments (manual)', () => {
    it('records partial and full payments; only the lender can', async () => {
      const listing = await createListing();
      const loan = (await requestLoan(borrower, listing).expect(201)).body.id;
      const early = await http()
        .post(`/api/v1/loans/${loan}/payments`)
        .set('Authorization', lender.auth)
        .send({ amountMinor: 1000 })
        .expect(409);
      expect(early.body).toMatchObject({
        code: 'PAYMENT_NOT_ALLOWED',
        params: { reason: 'not_approved' },
      });

      await act(lender, loan, 'approve').expect(200);
      await http()
        .post(`/api/v1/loans/${loan}/payments`)
        .set('Authorization', borrower.auth)
        .send({ amountMinor: 1000 })
        .expect(403);
      await http()
        .post(`/api/v1/loans/${loan}/payments`)
        .set('Authorization', lender.auth)
        .send({ amountMinor: 999999 })
        .expect(400);

      const part = await http()
        .post(`/api/v1/loans/${loan}/payments`)
        .set('Authorization', lender.auth)
        .send({ amountMinor: 50000, note: 'cash' })
        .expect(201);
      let view = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(view.body).toMatchObject({
        paymentStatus: 'PENDING',
        amountPaidMinor: 50000,
      });

      await http()
        .post(`/api/v1/loans/${loan}/payments`)
        .set('Authorization', lender.auth)
        .send({ amountMinor: 40000, note: 'telebirr' })
        .expect(201);
      view = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(view.body).toMatchObject({
        paymentStatus: 'PAID',
        amountPaidMinor: 90000,
      });

      await http()
        .post(`/api/v1/loans/${loan}/payments/${part.body.id}/refund`)
        .set('Authorization', lender.auth)
        .send({})
        .expect(200);
      view = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(view.body).toMatchObject({
        paymentStatus: 'PENDING',
        amountPaidMinor: 40000,
      });

      const list = await http()
        .get(`/api/v1/loans/${loan}/payments`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(list.body.map((p: { status: string }) => p.status)).toEqual([
        'REFUNDED',
        'PAID',
      ]);
    });

    it('refuses payments for free loans and lets lenders waive fees', async () => {
      const free = await createListing({
        title: 'Free ladder',
        pricing: { type: 'FREE' },
        depositMinor: null,
      });
      const freeLoan = (await requestLoan(borrower, free).expect(201)).body.id;
      await act(lender, freeLoan, 'approve').expect(200);
      const res = await http()
        .post(`/api/v1/loans/${freeLoan}/payments`)
        .set('Authorization', lender.auth)
        .send({ amountMinor: 100 })
        .expect(409);
      expect(res.body.params).toEqual({ reason: 'free' });

      const paid = (
        await requestLoan(borrower, await createListing()).expect(201)
      ).body.id;
      await act(lender, paid, 'approve').expect(200);
      await http()
        .post(`/api/v1/loans/${paid}/payments/waive`)
        .set('Authorization', lender.auth)
        .send({ note: 'Neighbor favour' })
        .expect(200);
      const view = await http()
        .get(`/api/v1/loans/${paid}`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(view.body.paymentStatus).toBe('WAIVED');
    });
  });

  describe('reviews', () => {
    it('lets both sides rate each other once after the return', async () => {
      const listing = await createListing();
      const pending = (
        await requestLoan(borrower, listing, {
          startsAt: at(50),
          endsAt: at(51),
        }).expect(201)
      ).body.id;
      const tooEarly = await http()
        .post(`/api/v1/loans/${pending}/reviews`)
        .set('Authorization', borrower.auth)
        .send({ rating: 5 })
        .expect(409);
      expect(tooEarly.body).toMatchObject({
        code: 'REVIEW_NOT_ALLOWED',
        params: { reason: 'not_returned' },
      });

      const loan = await returnedLoan(listing);
      await http()
        .post(`/api/v1/loans/${loan}/reviews`)
        .set('Authorization', borrower.auth)
        .send({ rating: 6 })
        .expect(400);
      await http()
        .post(`/api/v1/loans/${loan}/reviews`)
        .set('Authorization', borrower.auth)
        .send({ rating: 5, comment: 'Great drill, very kind' })
        .expect(201);
      await http()
        .post(`/api/v1/loans/${loan}/reviews`)
        .set('Authorization', lender.auth)
        .send({ rating: 4 })
        .expect(201);
      const twice = await http()
        .post(`/api/v1/loans/${loan}/reviews`)
        .set('Authorization', borrower.auth)
        .send({ rating: 1 })
        .expect(409);
      expect(twice.body.code).toBe('REVIEW_ALREADY_EXISTS');

      const view = await http()
        .get(`/api/v1/loans/${loan}`)
        .set('Authorization', borrower.auth)
        .expect(200);
      expect(view.body.reviews).toMatchObject({
        mine: { rating: 5 },
        theirs: { rating: 4 },
      });

      const loan2 = await returnedLoan(listing, borrower2, [60, 61]);
      await http()
        .post(`/api/v1/loans/${loan2}/reviews`)
        .set('Authorization', borrower2.auth)
        .send({ rating: 4 })
        .expect(201);

      const profile = await http()
        .get(`/api/v1/users/${lender.id}/reviews`)
        .set('Authorization', borrower2.auth)
        .expect(200);
      expect(profile.body.summary).toEqual({ averageRating: 4.5, count: 2 });
      expect(profile.body.items[0]).toMatchObject({
        as: 'lender',
        reviewer: { id: borrower2.id },
      });

      const stranger = await signUp(app, prisma);
      await http()
        .get(`/api/v1/users/${lender.id}/reviews`)
        .set('Authorization', stranger.auth)
        .expect(404);
    });
  });

  describe('disputes', () => {
    it('lets a party dispute and a moderator resolve it (audited)', async () => {
      const listing = await createListing();
      const loan = (await requestLoan(borrower, listing).expect(201)).body.id;
      await act(lender, loan, 'approve').expect(200);
      await act(lender, loan, 'pickup').expect(200);
      await act(lender, loan, 'dispute', { reason: 'no' }).expect(400);
      const disputed = await act(lender, loan, 'dispute', {
        reason: 'Returned with a broken chuck',
      }).expect(200);
      expect(disputed.body.status).toBe('DISPUTED');

      const base = `/api/v1/communities/${communityId}/loans`;
      await http()
        .get(`${base}?status=DISPUTED`)
        .set('Authorization', borrower.auth)
        .expect(403);
      const queue = await http()
        .get(`${base}?status=DISPUTED`)
        .set('Authorization', moderator.auth)
        .expect(200);
      expect(queue.body.items.map((l: { id: string }) => l.id)).toContain(loan);
      expect(
        queue.body.items.find((l: { id: string }) => l.id === loan).dispute,
      ).toMatchObject({
        reason: 'Returned with a broken chuck',
        raisedBy: { id: lender.id },
      });

      await http()
        .post(`${base}/${loan}/resolve`)
        .set('Authorization', lender.auth)
        .send({ outcome: 'RETURNED', note: 'ok' })
        .expect(403);
      const resolved = await http()
        .post(`${base}/${loan}/resolve`)
        .set('Authorization', moderator.auth)
        .send({ outcome: 'RETURNED', note: 'Borrower paid for the repair' })
        .expect(200);
      expect(resolved.body).toMatchObject({
        status: 'RETURNED',
        returnedAt: expect.any(String),
      });

      const audit = await prisma.auditLog.findFirst({
        where: { entityId: loan, action: 'loan.dispute_resolved' },
      });
      expect(audit).toMatchObject({ actorId: moderator.id, communityId });
    });

    it("doesn't let a moderator judge a dispute on their own loan", async () => {
      const own = (
        await http()
          .post(`/api/v1/communities/${communityId}/listings`)
          .set('Authorization', moderator.auth)
          .send({ title: 'Ladder', categoryId, pricing: { type: 'FREE' } })
          .expect(201)
      ).body.id;
      const loan = (await requestLoan(borrower, own).expect(201)).body.id;
      await act(moderator, loan, 'approve').expect(200);
      await act(moderator, loan, 'pickup').expect(200);
      await act(borrower, loan, 'dispute', {
        reason: 'It was missing a foot',
      }).expect(200);
      const res = await http()
        .post(`/api/v1/communities/${communityId}/loans/${loan}/resolve`)
        .set('Authorization', moderator.auth)
        .send({ outcome: 'RETURNED', note: 'All fine' })
        .expect(403);
      expect(res.body.code).toBe('LOAN_OWN_DISPUTE');
    });
  });
});
