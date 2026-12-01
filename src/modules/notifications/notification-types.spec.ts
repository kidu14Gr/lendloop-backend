import { SUPPORTED_LOCALES } from '../../common/i18n/locale.js';
import {
  NOTIFICATION_TYPES,
  renderNotification,
} from './notification-types.js';

const sample = {
  actorName: 'Abebe',
  listingTitle: 'Electric drill',
  postTitle: 'Need a big pot',
  communityName: 'Bole',
  dueAt: '2026-06-01T15:00:00Z',
  messagePreview: 'Hi!',
  loanId: 'loan-1',
  postId: 'post-1',
  communityId: 'c-1',
  conversationId: 'conv-1',
};

describe('notification types', () => {
  it.each(Object.keys(NOTIFICATION_TYPES))(
    '%s renders in every language',
    (type) => {
      for (const locale of SUPPORTED_LOCALES) {
        const rendered = renderNotification(type, sample, locale);
        expect(rendered.title.trim(), `${type}/${locale}`).not.toBe('');
        expect(rendered.title).not.toContain('undefined');
        expect(rendered.body).not.toContain('undefined');
        expect(rendered.path.startsWith('/')).toBe(true);
      }
    },
  );

  it('renders Amharic text and localized dates', () => {
    const am = renderNotification('loan.approved', sample, 'am');
    expect(am).toEqual({
      title: 'ጥያቄዎ ጸድቋል',
      body: 'Abebe የElectric drill ጥያቄዎን አጽድቀዋል።',
      path: '/loans/loan-1',
    });
    // 15:00 UTC is 18:00 in Addis Ababa.
    expect(renderNotification('loan.return_due', sample, 'en').body).toContain(
      '18:00',
    );
  });

  it('falls back safely for unknown types', () => {
    expect(renderNotification('nope', {}, 'en')).toEqual({
      title: 'nope',
      body: '',
      path: '/',
    });
  });
});
