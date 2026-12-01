import { z } from 'zod';
import { SUPPORTED_LOCALES } from '../../common/i18n/locale.js';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import {
  ItemCondition,
  ListingStatus,
  PricingPeriod,
} from '../../generated/prisma/enums.js';
import {
  allowedTypes,
  UPLOAD_POLICIES,
} from '../../infra/storage/upload-policy.js';

const MAX_PRICE_MINOR = 100_000_000; // 1,000,000.00 in any currency

/** FREE, or PAID with an amount (minor units) per hour/day/week. */
export const pricingSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('FREE') }),
  z.strictObject({
    type: z.literal('PAID'),
    /** Smallest currency unit: 15000 = 150.00 ETB. */
    amountMinor: z.number().int().positive().max(MAX_PRICE_MINOR),
    /** Defaults to the community's currency. */
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, 'ISO 4217, e.g. ETB')
      .optional(),
    period: z.enum(PricingPeriod),
  }),
]);

export type PricingInput = z.infer<typeof pricingSchema>;

const listingFields = {
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(4000).nullable().optional(),
  /** Language the owner wrote in. Defaults to the request language. */
  language: z.enum(SUPPORTED_LOCALES).optional(),
  categoryId: z.uuid(),
  /** Template the listing was started from (optional). */
  catalogItemId: z.uuid().nullable().optional(),
  condition: z.enum(ItemCondition).default('GOOD'),
  pricing: pricingSchema,
  /** Optional refundable deposit, in the listing's currency. */
  depositMinor: z
    .number()
    .int()
    .min(0)
    .max(MAX_PRICE_MINOR)
    .nullable()
    .optional(),
  quantity: z.number().int().min(1).max(1000).default(1),
  pickupNotes: z.string().trim().max(500).nullable().optional(),
};

export const createListingSchema = z.strictObject({
  ...listingFields,
  /** Save as DRAFT to finish later (e.g. after adding photos). */
  status: z.enum(['DRAFT', 'ACTIVE']).default('ACTIVE'),
});

export type CreateListingInput = z.infer<typeof createListingSchema>;

export const updateListingSchema = z
  .strictObject({
    title: listingFields.title.optional(),
    description: listingFields.description,
    language: listingFields.language,
    categoryId: listingFields.categoryId.optional(),
    catalogItemId: listingFields.catalogItemId,
    condition: z.enum(ItemCondition).optional(),
    pricing: pricingSchema.optional(),
    depositMinor: listingFields.depositMinor,
    quantity: z.number().int().min(1).max(1000).optional(),
    pickupNotes: listingFields.pickupNotes,
    status: z.enum(ListingStatus).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export type UpdateListingInput = z.infer<typeof updateListingSchema>;

export const listListingsQuerySchema = paginationQuerySchema.extend({
  /** Title search, English or Amharic, typo-tolerant. */
  q: z.string().trim().min(1).max(80).optional(),
  /** A top-level category includes its subcategories. */
  categoryId: z.uuid().optional(),
  pricing: z.enum(['FREE', 'PAID']).optional(),
  /** Only paid listings at or below this price (per their own period). */
  maxPriceMinor: z.coerce.number().int().positive().optional(),
  condition: z.enum(ItemCondition).optional(),
  /** `me` = my own listings in every status (drafts, paused…). */
  owner: z.union([z.literal('me'), z.uuid()]).optional(),
  /** Hide listings blocked at any point of this window (ISO 8601). */
  availableFrom: z.iso.datetime({ offset: true }).optional(),
  availableTo: z.iso.datetime({ offset: true }).optional(),
  sort: z.enum(['newest', 'oldest']).default('newest'),
});

export type ListListingsQuery = z.infer<typeof listListingsQuerySchema>;

// ── Photos ────────────────────────────────────────────────────────

export const MAX_PHOTOS_PER_LISTING = 8;

export const photoUploadRequestSchema = z.strictObject({
  contentType: z.enum(allowedTypes('listingPhoto')),
  /** Exact file size in bytes; the upload URL only accepts this size. */
  contentLength: z
    .number()
    .int()
    .positive()
    .max(UPLOAD_POLICIES.listingPhoto.maxBytes),
});

export const confirmPhotoSchema = z.strictObject({
  /** The `key` returned with the upload URL. */
  key: z.string().min(1).max(300),
});

export const reorderPhotosSchema = z.strictObject({
  /** Every photo id of the listing, in the new order. */
  photoIds: z.array(z.uuid()).min(1).max(MAX_PHOTOS_PER_LISTING),
});

// ── Blocked periods ───────────────────────────────────────────────

export const blockedPeriodSchema = z
  .strictObject({
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    reason: z.string().trim().max(200).optional(),
  })
  .refine((p) => new Date(p.endsAt) > new Date(p.startsAt), {
    path: ['endsAt'],
    message: 'Must be after startsAt',
  })
  .refine((p) => new Date(p.endsAt) > new Date(), {
    path: ['endsAt'],
    message: 'Must be in the future',
  })
  .refine(
    (p) =>
      new Date(p.startsAt).getTime() < Date.now() + 366 * 24 * 60 * 60 * 1000,
    { path: ['startsAt'], message: 'At most one year ahead' },
  );

export type BlockedPeriodInput = z.infer<typeof blockedPeriodSchema>;
