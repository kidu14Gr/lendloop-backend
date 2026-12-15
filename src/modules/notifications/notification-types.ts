import type { AppLocale } from '../../common/i18n/locale.js';

/**
 * Every notification the platform sends, in one place: which channels it
 * uses and its text in each language. Notifications store only `type` and
 * `data`; text is rendered in the recipient's language when shown or sent,
 * so a user switching to Amharic sees past notifications in Amharic too.
 *
 * To add a type: add an entry here (both languages) and call
 * `NotificationsService.notify()` where the event happens.
 */

/** Values templates can use. Ids for deep links, names for text. */
export interface NotificationData {
  actorName?: string;
  listingTitle?: string;
  postTitle?: string;
  communityName?: string;
  /** ISO date (rendered in the recipient's language and the community time zone). */
  dueAt?: string;
  /** ISO date the borrower asked to extend the loan to. */
  requestedDueAt?: string;
  timeZone?: string;
  messagePreview?: string;
  /** Unread messages in the conversation (chat notifications are grouped). */
  messageCount?: string;
  messageId?: string;
  listingId?: string;
  loanId?: string;
  postId?: string;
  communityId?: string;
  conversationId?: string;
  membershipId?: string;
  reportId?: string;
  postType?: string;
  [key: string]: string | undefined;
}

interface Channels {
  /** Stored and shown in the bell list. */
  inApp: boolean;
  /** Browser push + mobile push. */
  push: boolean;
  email: boolean;
}

interface Rendered {
  title: string;
  body: string;
}

interface NotificationType {
  channels: Channels;
  /** Path in the web app the notification opens. */
  path: (d: NotificationData) => string;
  text: Record<AppLocale, (d: NotificationData) => Rendered>;
}

function formatDate(
  iso: string | undefined,
  locale: AppLocale,
  timeZone?: string,
): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat(locale === 'am' ? 'am-ET' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timeZone ?? 'Africa/Addis_Ababa',
  }).format(new Date(iso));
}

const loanPath = (d: NotificationData) => `/loans/${d.loanId ?? ''}`;
const postPath = (d: NotificationData) => `/share/${d.postId ?? ''}`;

export const NOTIFICATION_TYPES = {
  // ── Membership ──
  'membership.applied': {
    channels: { inApp: true, push: true, email: true },
    path: () => '/admin/members',
    text: {
      en: (d) => ({
        title: 'New membership request',
        body: `${d.actorName} asked to join ${d.communityName}.`,
      }),
      am: (d) => ({
        title: 'አዲስ የአባልነት ጥያቄ',
        body: `${d.actorName} ${d.communityName}ን ለመቀላቀል ጠይቀዋል።`,
      }),
    },
  },
  'membership.approved': {
    channels: { inApp: true, push: true, email: true },
    path: () => '/rentals',
    text: {
      en: (d) => ({
        title: `Welcome to ${d.communityName}!`,
        body: 'Your membership was approved. Start borrowing and sharing with your neighbors.',
      }),
      am: (d) => ({
        title: `ወደ ${d.communityName} እንኳን ደህና መጡ!`,
        body: 'አባልነትዎ ጸድቋል። ከጎረቤቶችዎ ጋር መዋዋስና መጋራት ይጀምሩ።',
      }),
    },
  },
  'membership.rejected': {
    channels: { inApp: true, push: true, email: true },
    path: () => '/onboarding',
    text: {
      en: (d) => ({
        title: 'Membership request declined',
        body: `Your request to join ${d.communityName} was declined.`,
      }),
      am: (d) => ({
        title: 'የአባልነት ጥያቄ ተቀባይነት አላገኘም',
        body: `${d.communityName}ን የመቀላቀል ጥያቄዎ ተቀባይነት አላገኘም።`,
      }),
    },
  },

  // ── Rental loans ──
  'loan.requested': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: `New request for ${d.listingTitle}`,
        body: `${d.actorName} wants to borrow ${d.listingTitle}.`,
      }),
      am: (d) => ({
        title: `ለ${d.listingTitle} አዲስ ጥያቄ`,
        body: `${d.actorName} ${d.listingTitle}ን መዋስ ይፈልጋሉ።`,
      }),
    },
  },
  'loan.approved': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Request approved',
        body: `${d.actorName} approved your request for ${d.listingTitle}.`,
      }),
      am: (d) => ({
        title: 'ጥያቄዎ ጸድቋል',
        body: `${d.actorName} የ${d.listingTitle} ጥያቄዎን አጽድቀዋል።`,
      }),
    },
  },
  'loan.rejected': {
    channels: { inApp: true, push: true, email: false },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Request declined',
        body: `${d.actorName} declined your request for ${d.listingTitle}.`,
      }),
      am: (d) => ({
        title: 'ጥያቄዎ ተቀባይነት አላገኘም',
        body: `${d.actorName} የ${d.listingTitle} ጥያቄዎን አልተቀበሉም።`,
      }),
    },
  },
  'loan.cancelled': {
    channels: { inApp: true, push: true, email: false },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Loan cancelled',
        body: `${d.actorName} cancelled the loan of ${d.listingTitle}.`,
      }),
      am: (d) => ({
        title: 'ውሰቱ ተሰርዟል',
        body: `${d.actorName} የ${d.listingTitle} ውሰትን ሰርዘዋል።`,
      }),
    },
  },
  'loan.returned': {
    channels: { inApp: true, push: true, email: false },
    path: loanPath,
    text: {
      en: (d) => ({
        title: `Thanks for returning ${d.listingTitle}`,
        body: `How was it? Leave a review for ${d.actorName}.`,
      }),
      am: (d) => ({
        title: `${d.listingTitle}ን ስለመለሱ እናመሰግናለን`,
        body: `እንዴት ነበር? ለ${d.actorName} ግምገማ ይስጡ።`,
      }),
    },
  },
  'loan.return_due': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Return due soon',
        body: `Please return ${d.listingTitle} by ${formatDate(d.dueAt, 'en', d.timeZone)}.`,
      }),
      am: (d) => ({
        title: 'የመመለሻ ጊዜ ደርሷል',
        body: `እባክዎ ${d.listingTitle}ን እስከ ${formatDate(d.dueAt, 'am', d.timeZone)} ይመልሱ።`,
      }),
    },
  },
  'loan.overdue': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: `${d.listingTitle} is overdue`,
        body: 'The return date has passed. Please arrange the return.',
      }),
      am: (d) => ({
        title: `የ${d.listingTitle} የመመለሻ ጊዜ አልፏል`,
        body: 'የመመለሻው ቀን አልፏል። እባክዎ ለመመለስ ይነጋገሩ።',
      }),
    },
  },
  'loan.extension_requested': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Extension requested',
        body: `${d.actorName} wants to keep ${d.listingTitle} until ${formatDate(d.requestedDueAt, 'en', d.timeZone)}.`,
      }),
      am: (d) => ({
        title: 'የጊዜ ማራዘሚያ ተጠይቋል',
        body: `${d.actorName} ${d.listingTitle}ን እስከ ${formatDate(d.requestedDueAt, 'am', d.timeZone)} ማቆየት ይፈልጋሉ።`,
      }),
    },
  },
  'loan.extension_approved': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Extension approved',
        body: `You can keep ${d.listingTitle} until ${formatDate(d.requestedDueAt, 'en', d.timeZone)}.`,
      }),
      am: (d) => ({
        title: 'ማራዘሚያው ጸድቋል',
        body: `${d.listingTitle}ን እስከ ${formatDate(d.requestedDueAt, 'am', d.timeZone)} ማቆየት ይችላሉ።`,
      }),
    },
  },
  'loan.extension_declined': {
    channels: { inApp: true, push: true, email: false },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Extension declined',
        body: `Please return ${d.listingTitle} by ${formatDate(d.dueAt, 'en', d.timeZone)}.`,
      }),
      am: (d) => ({
        title: 'ማራዘሚያው ተቀባይነት አላገኘም',
        body: `እባክዎ ${d.listingTitle}ን እስከ ${formatDate(d.dueAt, 'am', d.timeZone)} ይመልሱ።`,
      }),
    },
  },
  'loan.request_expired': {
    channels: { inApp: true, push: false, email: false },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Request expired',
        body: `Your request for ${d.listingTitle} expired before it was answered.`,
      }),
      am: (d) => ({
        title: 'ጥያቄው ጊዜው አልፎበታል',
        body: `የ${d.listingTitle} ጥያቄዎ ምላሽ ሳያገኝ ጊዜው አልፏል።`,
      }),
    },
  },
  'loan.disputed': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'A problem was reported',
        body: `${d.actorName} reported a problem with ${d.listingTitle}. A moderator will help.`,
      }),
      am: (d) => ({
        title: 'ችግር ሪፖርት ተደርጓል',
        body: `${d.actorName} በ${d.listingTitle} ላይ ችግር ሪፖርት አድርገዋል። አወያይ ይረዳል።`,
      }),
    },
  },
  'loan.resolved': {
    channels: { inApp: true, push: true, email: true },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Dispute resolved',
        body: `The dispute about ${d.listingTitle} was resolved by a moderator.`,
      }),
      am: (d) => ({
        title: 'ክርክሩ ተፈትቷል',
        body: `ስለ${d.listingTitle} የነበረው ክርክር በአወያይ ተፈትቷል።`,
      }),
    },
  },
  'payment.recorded': {
    channels: { inApp: true, push: false, email: false },
    path: loanPath,
    text: {
      en: (d) => ({
        title: 'Payment recorded',
        body: `${d.actorName} recorded your payment for ${d.listingTitle}.`,
      }),
      am: (d) => ({
        title: 'ክፍያ ተመዝግቧል',
        body: `${d.actorName} የ${d.listingTitle} ክፍያዎን መዝግበዋል።`,
      }),
    },
  },

  // ── Neighbor Share ──
  'share.response.created': {
    channels: { inApp: true, push: true, email: false },
    path: postPath,
    text: {
      en: (d) => ({
        title: `${d.actorName} responded to your post`,
        body: d.postTitle ?? '',
      }),
      am: (d) => ({
        title: `${d.actorName} ለልጥፍዎ ምላሽ ሰጥተዋል`,
        body: d.postTitle ?? '',
      }),
    },
  },
  'share.response.accepted': {
    channels: { inApp: true, push: true, email: false },
    path: postPath,
    text: {
      en: (d) => ({
        title: `${d.actorName} accepted your response`,
        body: d.postTitle ?? '',
      }),
      am: (d) => ({
        title: `${d.actorName} ምላሽዎን ተቀብለዋል`,
        body: d.postTitle ?? '',
      }),
    },
  },
  'share.post.expired': {
    channels: { inApp: true, push: false, email: false },
    path: postPath,
    text: {
      en: (d) => ({
        title: 'Your post expired',
        body: `“${d.postTitle}” is no longer shown. You can extend it.`,
      }),
      am: (d) => ({
        title: 'ልጥፍዎ ጊዜው አልፏል',
        body: `“${d.postTitle}” ከእንግዲህ አይታይም። ማራዘም ይችላሉ።`,
      }),
    },
  },

  // ── Moderation ──
  'report.created': {
    channels: { inApp: true, push: true, email: false },
    path: () => '/admin/reports',
    text: {
      en: () => ({
        title: 'New report to review',
        body: 'A neighbor reported something in your community.',
      }),
      am: () => ({
        title: 'ለመገምገም አዲስ ሪፖርት',
        body: 'አንድ ጎረቤት በማህበረሰብዎ ውስጥ ያለ ነገርን ሪፖርት አድርገዋል።',
      }),
    },
  },
  'report.resolved': {
    channels: { inApp: true, push: false, email: false },
    path: () => '/rentals',
    text: {
      en: () => ({
        title: 'Your report was reviewed',
        body: 'Thank you. A moderator has looked into it.',
      }),
      am: () => ({
        title: 'ሪፖርትዎ ተገምግሟል',
        body: 'እናመሰግናለን። አወያይ ጉዳዩን ተመልክቷል።',
      }),
    },
  },

  // ── New in the community ──
  'listing.published': {
    channels: { inApp: true, push: true, email: true },
    path: (d) => `/rentals/${d.listingId ?? ''}`,
    text: {
      en: (d) => ({
        title: 'New for rent nearby',
        body: `${d.actorName} listed "${d.listingTitle}".`,
      }),
      am: (d) => ({
        title: 'በአካባቢዎ አዲስ የሚከራይ ዕቃ',
        body: `${d.actorName} "${d.listingTitle}" አስገብተዋል።`,
      }),
    },
  },
  'share.post.created': {
    channels: { inApp: true, push: true, email: true },
    path: postPath,
    text: {
      en: (d) => ({
        title:
          d.postType === 'OFFER'
            ? 'A neighbor is offering something'
            : 'A neighbor needs something',
        body: `${d.actorName}: "${d.postTitle}"`,
      }),
      am: (d) => ({
        title: d.postType === 'OFFER' ? 'ጎረቤት ዕቃ እያቀረቡ ነው' : 'ጎረቤት ዕቃ ይፈልጋሉ',
        body: `${d.actorName}: "${d.postTitle}"`,
      }),
    },
  },

  // ── Chat (grouped: one bell item per conversation until it's read) ──
  'chat.message': {
    channels: { inApp: true, push: true, email: true },
    path: (d) => `/messages/${d.conversationId ?? ''}`,
    text: {
      en: (d) => {
        const count = Number(d.messageCount ?? 1);
        return {
          title:
            count > 1
              ? `${count} new messages from ${d.actorName}`
              : (d.actorName ?? 'New message'),
          body: d.messagePreview ?? '',
        };
      },
      am: (d) => {
        const count = Number(d.messageCount ?? 1);
        return {
          title:
            count > 1
              ? `ከ${d.actorName} ${count} አዲስ መልዕክቶች`
              : (d.actorName ?? 'አዲስ መልዕክት'),
          body: d.messagePreview ?? '',
        };
      },
    },
  },
} satisfies Record<string, NotificationType>;

export type NotificationTypeKey = keyof typeof NOTIFICATION_TYPES;

export function isNotificationType(type: string): type is NotificationTypeKey {
  return type in NOTIFICATION_TYPES;
}

/** Title, body and link of a notification in `locale`. */
export function renderNotification(
  type: string,
  data: NotificationData,
  locale: AppLocale,
): Rendered & { path: string } {
  if (!isNotificationType(type)) return { title: type, body: '', path: '/' };
  const definition: NotificationType = NOTIFICATION_TYPES[type];
  return { ...definition.text[locale](data), path: definition.path(data) };
}

export function channelsOf(type: NotificationTypeKey): Channels {
  return NOTIFICATION_TYPES[type].channels;
}
