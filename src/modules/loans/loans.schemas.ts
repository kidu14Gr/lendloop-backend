import { z } from 'zod';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import { LoanStatus } from '../../generated/prisma/enums.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Longest single loan. */
export const MAX_LOAN_DAYS = 90;
/** How far ahead a loan may start. */
export const MAX_LEAD_DAYS = 180;
/** Small allowance for clocks and "starting now" requests. */
const PAST_TOLERANCE_MS = 10 * 60 * 1000;

export const requestLoanSchema = z
  .strictObject({
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    quantity: z.number().int().min(1).max(1000).default(1),
    /** Note to the owner ("I need it for the weekend…"). */
    message: z.string().trim().max(1000).optional(),
  })
  .refine(
    (v) => new Date(v.startsAt).getTime() > Date.now() - PAST_TOLERANCE_MS,
    {
      path: ['startsAt'],
      message: 'Must not be in the past',
    },
  )
  .refine((v) => new Date(v.endsAt) > new Date(v.startsAt), {
    path: ['endsAt'],
    message: 'Must be after startsAt',
  })
  .refine(
    (v) =>
      new Date(v.endsAt).getTime() - new Date(v.startsAt).getTime() <=
      MAX_LOAN_DAYS * DAY_MS,
    { path: ['endsAt'], message: `At most ${MAX_LOAN_DAYS} days` },
  )
  .refine(
    (v) => new Date(v.startsAt).getTime() < Date.now() + MAX_LEAD_DAYS * DAY_MS,
    { path: ['startsAt'], message: `At most ${MAX_LEAD_DAYS} days ahead` },
  );

export type RequestLoanInput = z.infer<typeof requestLoanSchema>;

/** Borrower asks to keep the item longer (new due date). */
export const requestExtensionSchema = z
  .strictObject({
    endsAt: z.iso.datetime({ offset: true }),
    note: z.string().trim().max(500).optional(),
  })
  .refine((v) => new Date(v.endsAt).getTime() > Date.now(), {
    path: ['endsAt'],
    message: 'Must be in the future',
  });

export type RequestExtensionInput = z.infer<typeof requestExtensionSchema>;

export const availabilityQuerySchema = z.object({
  /** Defaults to now. */
  from: z.iso.datetime({ offset: true }).optional(),
  /** Defaults to 60 days after `from`; at most 180 days. */
  to: z.iso.datetime({ offset: true }).optional(),
});

export const listMyLoansQuerySchema = paginationQuerySchema.extend({
  /** My loans as borrower or as lender (default: both). */
  role: z.enum(['borrower', 'lender']).optional(),
  /** open = still in progress, closed = finished. */
  state: z.enum(['open', 'closed']).optional(),
  status: z.enum(LoanStatus).optional(),
  communityId: z.uuid().optional(),
});

export type ListMyLoansQuery = z.infer<typeof listMyLoansQuerySchema>;

export const listCommunityLoansQuerySchema = paginationQuerySchema.extend({
  status: z.enum(LoanStatus).optional(),
});

export const noteSchema = z.strictObject({
  note: z.string().trim().max(500).optional(),
});

export const reasonSchema = z.strictObject({
  reason: z.string().trim().max(500).optional(),
});

export const disputeSchema = z.strictObject({
  /** What went wrong (damage, not returned, not as described…). */
  reason: z.string().trim().min(5).max(500),
});

export const resolveSchema = z.strictObject({
  /** RETURNED = closed normally; CANCELLED = voided. */
  outcome: z.enum(['RETURNED', 'CANCELLED']),
  note: z.string().trim().min(3).max(500),
});
