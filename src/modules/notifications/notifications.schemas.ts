import { z } from 'zod';
import { paginationQuerySchema } from '../../common/utils/pagination.js';
import { NOTIFICATION_CATEGORIES } from './notification-preferences.js';

export const registerDeviceSchema = z.discriminatedUnion('platform', [
  z.strictObject({
    platform: z.enum(['IOS', 'ANDROID']),
    /** From expo-notifications: ExponentPushToken[…] */
    token: z
      .string()
      .regex(/^Expo(nent)?PushToken\[.+\]$/, 'Must be an Expo push token'),
  }),
  z.strictObject({
    platform: z.literal('WEB'),
    /** `PushSubscription.toJSON()` from the browser. */
    subscription: z.object({
      endpoint: z.url({ protocol: /^https$/ }),
      keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
    }),
  }),
]);

export type RegisterDeviceInput = z.infer<typeof registerDeviceSchema>;

export const unregisterDeviceSchema = z.strictObject({
  /** The Expo token, or the Web Push endpoint. */
  token: z.string().min(1).max(2000),
});

export const listNotificationsQuerySchema = paginationQuerySchema.extend({
  unreadOnly: z.stringbool().default(false),
});

const channelFlags = z
  .strictObject({
    inApp: z.boolean(),
    push: z.boolean(),
    email: z.boolean(),
  })
  .partial();

/** Change any switches; anything left out stays as it is. */
export const updatePreferencesSchema = z
  .strictObject({
    /** Master switches. `email` is the same as PATCH /me emailNotifications. */
    channels: channelFlags.optional(),
    categories: z
      .partialRecord(z.enum(NOTIFICATION_CATEGORIES), channelFlags)
      .optional(),
  })
  .refine((v) => v.channels || v.categories, {
    message: 'Provide channels or categories',
  });

export type UpdatePreferencesInput = z.infer<typeof updatePreferencesSchema>;
