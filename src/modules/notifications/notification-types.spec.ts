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
  requestedDueAt: '2026-06-03T15:00:00Z',
  messagePreview: 'Hi!',
  loanId: 'loan-1',
  postId: 'post-1',
  communityId: 'c-1',
  conversationId: 'conv-1',
  listingId: 'listing-1',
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

  // Links open pages of the web app (lendloop-frontend/src/app/[locale]/(app)).
  it.each([
    ['membership.applied', '/admin/members'],
    ['membership.approved', '/rentals'],
    ['membership.rejected', '/onboarding'],
    ['loan.requested', '/loans/loan-1'],
    ['share.response.created', '/share/post-1'],
    ['share.post.expired', '/share/post-1'],
    ['report.created', '/admin/reports'],
    ['report.resolved', '/rentals'],
    ['chat.message', '/messages/conv-1'],
    ['listing.published', '/rentals/listing-1'],
    ['share.post.created', '/share/post-1'],
  ])('%s links to %s', (type, path) => {
    expect(renderNotification(type, sample, 'en').path).toBe(path);
  });

  it('never links to a page the web app does not have', () => {
    const webRoutes =
      /^\/(rentals(\/[^/]+)?|share(\/[^/]+)?|loans(\/[^/]+)?|messages(\/[^/]+)?|onboarding|admin\/(members|reports|disputes)|notifications)$/;
    for (const type of Object.keys(NOTIFICATION_TYPES)) {
      const { path } = renderNotification(type, sample, 'en');
      expect(path, type).toMatch(webRoutes);
    }
  });

  it('groups chat messages from one person', () => {
    expect(
      renderNotification('chat.message', { ...sample, messageCount: '3' }, 'en')
        .title,
    ).toBe('3 new messages from Abebe');
    expect(renderNotification('chat.message', sample, 'en').title).toBe(
      'Abebe',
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
