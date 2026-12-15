import type { NotificationTypeKey } from './notification-types.js';
import { channelsOf } from './notification-types.js';

/**
 * What users can switch on and off: three channels (in-app, push, email),
 * each with a master switch, and per category a switch per channel.
 *
 * Stored on the user as JSON holding only what differs from the defaults,
 * so new categories and changed defaults apply to everyone automatically.
 * The email master switch is the `emailNotifications` column.
 */

export const CHANNELS = ['inApp', 'push', 'email'] as const;
export type Channel = (typeof CHANNELS)[number];
type ChannelFlags = Record<Channel, boolean>;

export const NOTIFICATION_CATEGORIES = [
  'messages',
  'rentals',
  'reminders',
  'payments',
  'share',
  'community',
  'disputes',
  'membership',
  'moderation',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

interface CategoryDefinition {
  types: NotificationTypeKey[];
  defaults: ChannelFlags;
  /** Shown only to community moderators/admins and platform admins. */
  staffOnly?: boolean;
}

export const CATEGORY_DEFINITIONS: Record<
  NotificationCategory,
  CategoryDefinition
> = {
  messages: {
    types: ['chat.message'],
    defaults: { inApp: true, push: true, email: true },
  },
  rentals: {
    types: [
      'loan.requested',
      'loan.approved',
      'loan.rejected',
      'loan.cancelled',
      'loan.request_expired',
      'loan.returned',
      'loan.extension_requested',
      'loan.extension_approved',
      'loan.extension_declined',
    ],
    defaults: { inApp: true, push: true, email: true },
  },
  reminders: {
    types: ['loan.return_due', 'loan.overdue'],
    defaults: { inApp: true, push: true, email: true },
  },
  payments: {
    types: ['payment.recorded'],
    defaults: { inApp: true, push: true, email: false },
  },
  share: {
    types: [
      'share.response.created',
      'share.response.accepted',
      'share.post.expired',
    ],
    defaults: { inApp: true, push: true, email: false },
  },
  community: {
    types: ['listing.published', 'share.post.created'],
    defaults: { inApp: true, push: false, email: false },
  },
  disputes: {
    types: ['loan.disputed', 'loan.resolved', 'report.resolved'],
    defaults: { inApp: true, push: true, email: true },
  },
  membership: {
    types: ['membership.approved', 'membership.rejected'],
    defaults: { inApp: true, push: true, email: true },
  },
  moderation: {
    types: ['membership.applied', 'report.created'],
    defaults: { inApp: true, push: true, email: true },
    staffOnly: true,
  },
};

const CATEGORY_OF_TYPE = new Map<NotificationTypeKey, NotificationCategory>(
  NOTIFICATION_CATEGORIES.flatMap((category) =>
    CATEGORY_DEFINITIONS[category].types.map(
      (type) => [type, category] as const,
    ),
  ),
);

export function categoryOf(type: NotificationTypeKey): NotificationCategory {
  const category = CATEGORY_OF_TYPE.get(type);
  if (!category) throw new Error(`Notification type ${type} has no category`);
  return category;
}

/** Channels a category can use at all (any of its types sends on it). */
export function availableChannels(
  category: NotificationCategory,
): ChannelFlags {
  const types = CATEGORY_DEFINITIONS[category].types;
  return {
    inApp: types.some((t) => channelsOf(t).inApp),
    push: types.some((t) => channelsOf(t).push),
    email: types.some((t) => channelsOf(t).email),
  };
}

/** What is stored in `users.notification_prefs`. */
export interface StoredPreferences {
  channels?: Partial<Record<'inApp' | 'push', boolean>>;
  categories?: Partial<Record<NotificationCategory, Partial<ChannelFlags>>>;
}

export function parseStored(value: unknown): StoredPreferences {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as StoredPreferences)
    : {};
}

interface PreferenceOwner {
  emailNotifications: boolean;
  notificationPrefs: unknown;
}

export function masterSwitches(user: PreferenceOwner): ChannelFlags {
  const stored = parseStored(user.notificationPrefs);
  return {
    inApp: stored.channels?.inApp ?? true,
    push: stored.channels?.push ?? true,
    email: user.emailNotifications,
  };
}

/** The user's choice for one category, ignoring master switches. */
export function categorySwitches(
  user: PreferenceOwner,
  category: NotificationCategory,
): ChannelFlags {
  const stored = parseStored(user.notificationPrefs).categories?.[category];
  const defaults = CATEGORY_DEFINITIONS[category].defaults;
  return {
    inApp: stored?.inApp ?? defaults.inApp,
    push: stored?.push ?? defaults.push,
    email: stored?.email ?? defaults.email,
  };
}

/**
 * Whether `user` gets `type` on `channel`: the type must use the channel and
 * both the channel's master switch and the category switch must be on.
 */
export function wants(
  user: PreferenceOwner,
  type: NotificationTypeKey,
  channel: Channel,
): boolean {
  if (!channelsOf(type)[channel]) return false;
  if (!masterSwitches(user)[channel]) return false;
  return categorySwitches(user, categoryOf(type))[channel];
}

/** The settings screen: every category with its switches and what's available. */
export function preferencesView(user: PreferenceOwner, isStaff: boolean) {
  return {
    channels: masterSwitches(user),
    categories: NOTIFICATION_CATEGORIES.filter(
      (category) => isStaff || !CATEGORY_DEFINITIONS[category].staffOnly,
    ).map((key) => ({
      key,
      enabled: categorySwitches(user, key),
      available: availableChannels(key),
    })),
  };
}

/** Applies a partial change, keeping only values that differ from defaults. */
export function mergePreferences(
  current: unknown,
  change: {
    channels?: Partial<Record<'inApp' | 'push', boolean>>;
    categories?: Partial<Record<NotificationCategory, Partial<ChannelFlags>>>;
  },
): StoredPreferences {
  const stored = parseStored(current);
  const channels = { ...stored.channels, ...change.channels };
  for (const key of ['inApp', 'push'] as const) {
    if (channels[key] === true) delete channels[key];
  }
  const categories: StoredPreferences['categories'] = {
    ...stored.categories,
  };
  for (const [key, flags] of Object.entries(change.categories ?? {})) {
    const category = key as NotificationCategory;
    const merged: Partial<ChannelFlags> = {
      ...categories[category],
      ...flags,
    };
    const defaults = CATEGORY_DEFINITIONS[category].defaults;
    for (const channel of CHANNELS) {
      if (merged[channel] === defaults[channel]) delete merged[channel];
    }
    if (Object.keys(merged).length) categories[category] = merged;
    else delete categories[category];
  }
  return {
    ...(Object.keys(channels).length && { channels }),
    ...(Object.keys(categories).length && { categories }),
  };
}
