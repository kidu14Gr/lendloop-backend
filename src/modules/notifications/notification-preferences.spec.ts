import {
  CATEGORY_DEFINITIONS,
  categoryOf,
  mergePreferences,
  preferencesView,
  wants,
} from './notification-preferences.js';
import { NOTIFICATION_TYPES } from './notification-types.js';

const user = (notificationPrefs: unknown = {}, emailNotifications = true) => ({
  notificationPrefs,
  emailNotifications,
});

describe('notification preferences', () => {
  it('puts every notification type in exactly one category', () => {
    const all = Object.values(CATEGORY_DEFINITIONS).flatMap((c) => c.types);
    expect(new Set(all).size).toBe(all.length);
    for (const type of Object.keys(NOTIFICATION_TYPES)) {
      expect(() => categoryOf(type as never), type).not.toThrow();
    }
  });

  it('uses category defaults when nothing is stored', () => {
    expect(wants(user(), 'loan.approved', 'email')).toBe(true);
    expect(wants(user(), 'payment.recorded', 'email')).toBe(false);
    expect(wants(user(), 'listing.published', 'inApp')).toBe(true);
    expect(wants(user(), 'listing.published', 'push')).toBe(false);
  });

  it('needs both the channel master switch and the category switch', () => {
    const pushOff = user({ channels: { push: false } });
    expect(wants(pushOff, 'loan.approved', 'push')).toBe(false);
    expect(wants(pushOff, 'loan.approved', 'inApp')).toBe(true);
    expect(wants(user({}, false), 'loan.approved', 'email')).toBe(false);
    const rentalsQuiet = user({ categories: { rentals: { push: false } } });
    expect(wants(rentalsQuiet, 'loan.approved', 'push')).toBe(false);
    expect(wants(rentalsQuiet, 'loan.overdue', 'push')).toBe(true);
  });

  it('stores only what differs from the defaults', () => {
    let stored = mergePreferences(
      {},
      {
        channels: { push: false },
        categories: { rentals: { email: false }, community: { push: true } },
      },
    );
    expect(stored).toEqual({
      channels: { push: false },
      categories: { rentals: { email: false }, community: { push: true } },
    });
    stored = mergePreferences(stored, {
      channels: { push: true },
      categories: { rentals: { email: true } },
    });
    expect(stored).toEqual({ categories: { community: { push: true } } });
  });

  it('hides moderation settings from members', () => {
    const keys = (staff: boolean) =>
      preferencesView(user(), staff).categories.map((c) => c.key);
    expect(keys(false)).not.toContain('moderation');
    expect(keys(true)).toContain('moderation');
  });
});
