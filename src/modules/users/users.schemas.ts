import { z } from 'zod';
import { SUPPORTED_LOCALES } from '../../common/i18n/locale.js';

/**
 * Fields a user may change about themselves. Email, phone, names and avatar
 * are owned by Clerk (changed in the Clerk account UI, synced by webhook).
 */
export const updateMeSchema = z
  .strictObject({
    displayName: z.string().trim().min(2).max(120).optional(),
    bio: z.string().trim().max(500).nullable().optional(),
    /** Saved language: used for notifications and when the app sends no Accept-Language. */
    locale: z.enum(SUPPORTED_LOCALES).optional(),
    /** Turn notification emails on or off. */
    emailNotifications: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export type UpdateMeInput = z.infer<typeof updateMeSchema>;
