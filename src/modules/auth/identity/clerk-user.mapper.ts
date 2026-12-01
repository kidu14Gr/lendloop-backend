import { z } from 'zod';
import type { IdentityProfile } from './identity.types.js';

const E164 = /^\+[1-9][0-9]{6,14}$/;

/**
 * Clerk's user JSON (webhook `data`, Backend API responses). Parsed loosely:
 * only the fields we use are validated, extra fields are ignored, so Clerk
 * adding fields never breaks us.
 */
const clerkUserJsonSchema = z.looseObject({
  id: z.string().min(1),
  email_addresses: z
    .array(z.looseObject({ id: z.string(), email_address: z.string() }))
    .default([]),
  primary_email_address_id: z.string().nullish(),
  phone_numbers: z
    .array(z.looseObject({ id: z.string(), phone_number: z.string() }))
    .default([]),
  primary_phone_number_id: z.string().nullish(),
  first_name: z.string().nullish(),
  last_name: z.string().nullish(),
  username: z.string().nullish(),
  image_url: z.string().nullish(),
  /** Milliseconds since epoch. */
  updated_at: z.number().int().nonnegative(),
});

export type ClerkUserJson = z.input<typeof clerkUserJsonSchema>;

/** Picks the primary entry, falling back to the first one. */
function primary<T extends { id: string }>(
  items: T[],
  primaryId: string | null | undefined,
): T | undefined {
  return items.find((item) => item.id === primaryId) ?? items[0];
}

function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Clerk user JSON → provider-neutral profile. Throws ZodError if malformed. */
export function profileFromClerkUserJson(json: unknown): IdentityProfile {
  const user = clerkUserJsonSchema.parse(json);
  const email = clean(
    primary(user.email_addresses, user.primary_email_address_id)?.email_address,
  );
  const phone = clean(
    primary(user.phone_numbers, user.primary_phone_number_id)?.phone_number,
  );

  return {
    externalId: user.id,
    email: email?.toLowerCase() ?? null,
    phone: phone && E164.test(phone) ? phone : null,
    firstName: clean(user.first_name),
    lastName: clean(user.last_name),
    username: clean(user.username),
    avatarUrl: clean(user.image_url),
    updatedAt: new Date(user.updated_at),
  };
}

/**
 * Name shown to neighbors when an account is created. Users can change it
 * later (PATCH /me); Clerk updates never overwrite it.
 */
export function defaultDisplayName(profile: IdentityProfile): string {
  const fullName = [profile.firstName, profile.lastName]
    .filter(Boolean)
    .join(' ');
  const name =
    fullName || profile.username || profile.email?.split('@')[0] || 'Neighbor';
  return name.slice(0, 120);
}
