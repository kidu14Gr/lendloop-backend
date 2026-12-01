import { z } from 'zod';

export const createInviteCodeSchema = z.strictObject({
  /** Omit for unlimited uses. */
  maxUses: z.number().int().min(1).max(10_000).optional(),
  /** ISO 8601 date-time, e.g. `2026-12-31T21:00:00Z`. Omit for no expiry. */
  expiresAt: z.iso
    .datetime({ offset: true })
    .refine((value) => new Date(value) > new Date(), 'Must be in the future')
    .optional(),
});

export type CreateInviteCodeInput = z.infer<typeof createInviteCodeSchema>;

export const listInviteCodesQuerySchema = z.object({
  /** Include revoked, expired and used-up codes. */
  includeInactive: z.stringbool().default(false),
});
