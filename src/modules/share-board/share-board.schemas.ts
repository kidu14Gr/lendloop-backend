import { z } from 'zod';
import { SUPPORTED_LOCALES } from '../../common/i18n/locale.js';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import {
  SharePostStatus,
  SharePostType,
} from '../../generated/prisma/enums.js';

/** Longest a post may stay open (renewals included). */
export const MAX_POST_LIFETIME_HOURS = 24 * 30;

export const createSharePostSchema = z
  .strictObject({
    /** NEED = "I need…", OFFER = "I can lend…". */
    type: z.enum(SharePostType),
    title: z.string().trim().min(3).max(120),
    body: z.string().trim().max(2000).optional(),
    language: z.enum(SUPPORTED_LOCALES).optional(),
    /** A Neighbor Share category (SHARE or BOTH scope). */
    categoryId: z.uuid().optional(),
    quantity: z.number().int().min(1).max(1000).optional(),
    /** NEED only: when you need it by (ISO 8601). */
    neededBy: z.iso.datetime({ offset: true }).optional(),
    /** Defaults to the community setting (72 h unless changed). */
    expiresInHours: z
      .number()
      .int()
      .min(1)
      .max(MAX_POST_LIFETIME_HOURS)
      .optional(),
  })
  .refine((p) => p.type === 'NEED' || p.neededBy === undefined, {
    path: ['neededBy'],
    message: 'Only for NEED posts',
  })
  .refine((p) => !p.neededBy || new Date(p.neededBy) > new Date(), {
    path: ['neededBy'],
    message: 'Must be in the future',
  });

export type CreateSharePostInput = z.infer<typeof createSharePostSchema>;

export const updateSharePostSchema = z
  .strictObject({
    title: z.string().trim().min(3).max(120).optional(),
    body: z.string().trim().max(2000).nullable().optional(),
    categoryId: z.uuid().nullable().optional(),
    quantity: z.number().int().min(1).max(1000).nullable().optional(),
    neededBy: z.iso.datetime({ offset: true }).nullable().optional(),
    /** FULFILLED (got/gave it) or CLOSED (no longer needed). */
    status: z.enum(['FULFILLED', 'CLOSED']).optional(),
    /** Keep the post open this many more hours from now (re-opens an expired post). */
    extendHours: z
      .number()
      .int()
      .min(1)
      .max(MAX_POST_LIFETIME_HOURS)
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export type UpdateSharePostInput = z.infer<typeof updateSharePostSchema>;

export const listSharePostsQuerySchema = paginationQuerySchema.extend({
  type: z.enum(SharePostType).optional(),
  /** A top-level category includes its subcategories. */
  categoryId: z.uuid().optional(),
  /** Title search, English or Amharic, typo-tolerant. */
  q: z.string().trim().min(1).max(80).optional(),
  /** `me` = my own posts in every status. */
  author: z.literal('me').optional(),
  /** With author=me: filter by status. */
  status: z.enum(SharePostStatus).optional(),
});

export type ListSharePostsQuery = z.infer<typeof listSharePostsQuerySchema>;

export const respondSchema = z.strictObject({
  /** First chat message to the author ("I have a big pot, come by after 5"). */
  message: z.string().trim().min(1).max(1000).optional(),
});

export const acceptSchema = z.strictObject({
  /** Also mark the post FULFILLED (no more responses needed). */
  closePost: z.boolean().default(false),
});
