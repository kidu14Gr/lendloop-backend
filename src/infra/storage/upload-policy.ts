import { randomUUID } from 'node:crypto';

/** What may be uploaded, per purpose. */
export const UPLOAD_POLICIES = {
  listingPhoto: {
    maxBytes: 10 * 1024 * 1024,
    types: {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/heic': 'heic',
    },
  },
  residenceProof: {
    maxBytes: 10 * 1024 * 1024,
    types: {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/heic': 'heic',
      'application/pdf': 'pdf',
    },
  },
} as const;

export type UploadPurpose = keyof typeof UPLOAD_POLICIES;

/** Allowed content types of a purpose, for Zod enums. */
export function allowedTypes<P extends UploadPurpose>(purpose: P) {
  return Object.keys(UPLOAD_POLICIES[purpose].types) as [
    keyof (typeof UPLOAD_POLICIES)[P]['types'] & string,
    ...(keyof (typeof UPLOAD_POLICIES)[P]['types'] & string)[],
  ];
}

/**
 * New random object key under `prefix`, e.g.
 * `listings/<listingId>/<uuid>.jpg`. The prefix ties an upload to the record
 * it belongs to, so a client can't attach someone else's file.
 */
export function buildObjectKey(
  prefix: string,
  purpose: UploadPurpose,
  contentType: string,
): string {
  const types: Record<string, string> = UPLOAD_POLICIES[purpose].types;
  return `${prefix}/${randomUUID()}.${types[contentType]}`;
}
