import { z } from 'zod';
import { SUPPORTED_LOCALES } from '../../common/i18n/locale.js';

/**
 * Community-level knobs stored in `communities.settings` (JSONB). Always read
 * through `parseCommunitySettings` so missing keys get their defaults and
 * new settings never need a migration.
 */
export const communitySettingsSchema = z.object({
  /** Applications must include a valid invite code. */
  requireInviteCode: z.boolean().default(false),
  /** How long a Neighbor Share post stays open before it expires (Phase 8). */
  sharePostLifetimeHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 30)
    .default(72),
});

export type CommunitySettings = z.infer<typeof communitySettingsSchema>;

/** Stored JSON → settings with defaults. Unknown/invalid stored values fall back to defaults. */
export function parseCommunitySettings(value: unknown): CommunitySettings {
  const result = communitySettingsSchema.safeParse(value ?? {});
  return result.success ? result.data : communitySettingsSchema.parse({});
}

const TIME_ZONES = new Set(Intl.supportedValuesOf('timeZone'));
const locale = z.enum(SUPPORTED_LOCALES);

export const createCommunitySchema = z
  .strictObject({
    name: z.string().trim().min(2).max(120),
    /** URL-friendly id used in links: lower-case letters, digits and dashes. */
    slug: z
      .string()
      .trim()
      .min(2)
      .max(80)
      .regex(
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
        'Use lower-case letters, digits and dashes',
      ),
    description: z.string().trim().max(2000).optional(),
    city: z.string().trim().max(120).optional(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2, e.g. ET')
      .default('ET'),
    timezone: z
      .string()
      .refine((tz) => TIME_ZONES.has(tz), 'Unknown time zone')
      .default('Africa/Addis_Ababa'),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/, 'ISO 4217, e.g. ETB')
      .default('ETB'),
    defaultLocale: locale.default('en'),
    supportedLocales: z
      .array(locale)
      .min(1)
      .default(['en', 'am'])
      .refine(
        (list) => new Set(list).size === list.length,
        'Duplicate locales',
      ),
    settings: communitySettingsSchema.partial().optional(),
  })
  .refine((c) => c.supportedLocales.includes(c.defaultLocale), {
    path: ['defaultLocale'],
    message: 'Must be one of supportedLocales',
  });

export type CreateCommunityInput = z.infer<typeof createCommunitySchema>;

/**
 * Editable by community admins. `isActive` (closing a community) is
 * platform-only and checked in the service.
 */
export const updateCommunitySchema = z
  .strictObject({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    city: z.string().trim().max(120).nullable().optional(),
    defaultLocale: locale.optional(),
    settings: communitySettingsSchema.partial().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update',
  });

export type UpdateCommunityInput = z.infer<typeof updateCommunitySchema>;

export const communityIdParam = z.uuid();
