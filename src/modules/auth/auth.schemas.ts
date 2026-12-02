import { z } from 'zod';
import { SUPPORTED_LOCALES } from '../../common/i18n/locale.js';

/** 8–128 characters; strength (common passwords…) is checked by PasswordService. */
export const passwordSchema = z
  .string()
  .min(8, 'At least 8 characters')
  .max(128);

const base = {
  password: passwordSchema,
  displayName: z.string().trim().min(2).max(120),
  locale: z.enum(SUPPORTED_LOCALES).optional(),
};

export const signUpSchema = z.discriminatedUnion('method', [
  z.strictObject({
    method: z.literal('email'),
    email: z.email().max(320),
    ...base,
  }),
  /** Any common format: 0911…, +251 911…, 911…; normalized to E.164. */
  z.strictObject({
    method: z.literal('phone'),
    phone: z.string().trim().min(6).max(24),
    ...base,
  }),
]);
export type SignUpInput = z.infer<typeof signUpSchema>;

export const verifySchema = z.strictObject({
  verificationId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, '6 digits'),
});

export const resendSchema = z.strictObject({ verificationId: z.uuid() });

export const signInSchema = z.strictObject({
  /** Email or phone number. */
  identifier: z.string().trim().min(3).max(320),
  password: z.string().min(1).max(128),
});

export const googleSchema = z.strictObject({
  idToken: z.string().min(20).max(4096),
});

export const refreshSchema = z.strictObject({
  /** Only for clients that can't use cookies (mobile), with `x-auth-transport: body`. */
  refreshToken: z.string().min(20).max(200).optional(),
});

export const forgotPasswordSchema = z.strictObject({
  identifier: z.string().trim().min(3).max(320),
});

export const resetPasswordSchema = z.strictObject({
  verificationId: z.uuid(),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, '6 digits'),
  password: passwordSchema,
});

export const changePasswordSchema = z.strictObject({
  /** Required when the account already has a password (Google-only accounts can set one). */
  currentPassword: z.string().max(128).optional(),
  newPassword: passwordSchema,
});
