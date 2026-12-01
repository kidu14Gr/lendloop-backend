import type {
  CommunityRole,
  MembershipStatus,
  PlatformRole,
} from '../../generated/prisma/client.js';

/**
 * Every permission the API checks. Routes declare what they need with
 * `@RequirePermissions(...)`; roles map to permissions below. Values are
 * stable strings — the web/mobile apps receive them (GET /me) to show or hide
 * UI, so never rename one.
 *
 * Two scopes:
 * - `platform.*` — whole-platform administration (SUPER_ADMIN only).
 * - everything else — inside one community; needs an ACTIVE membership in
 *   the community named by the route's `:communityId` parameter.
 */
export const Permission = {
  // ── Platform (SUPER_ADMIN) ──
  PLATFORM_COMMUNITIES_MANAGE: 'platform.communities.manage',
  PLATFORM_USERS_MANAGE: 'platform.users.manage',
  PLATFORM_CATALOG_MANAGE: 'platform.catalog.manage',
  PLATFORM_SETTINGS_MANAGE: 'platform.settings.manage',
  PLATFORM_AUDIT_READ: 'platform.audit.read',

  // ── Community: every active member ──
  COMMUNITY_READ: 'community.read',
  LISTINGS_CREATE: 'listings.create',
  LOANS_REQUEST: 'loans.request',
  SHARE_POSTS_CREATE: 'share_posts.create',
  CHAT_USE: 'chat.use',
  REPORTS_CREATE: 'reports.create',

  // ── Community: moderators ──
  MEMBERS_READ: 'members.read',
  LISTINGS_MODERATE: 'listings.moderate',
  SHARE_POSTS_MODERATE: 'share_posts.moderate',
  REPORTS_MANAGE: 'reports.manage',
  LOANS_RESOLVE_DISPUTES: 'loans.resolve_disputes',

  // ── Community: admins ──
  MEMBERS_APPROVE: 'members.approve',
  MEMBERS_MANAGE: 'members.manage',
  INVITES_MANAGE: 'invites.manage',
  CATEGORIES_MANAGE: 'categories.manage',
  COMMUNITY_SETTINGS_MANAGE: 'community.settings.manage',
  /** Community dashboard: stats and the community's audit log. */
  COMMUNITY_INSIGHTS_READ: 'community.insights.read',
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];

export const ALL_PERMISSIONS: readonly Permission[] = Object.values(Permission);

export function isPlatformPermission(permission: Permission): boolean {
  return permission.startsWith('platform.');
}

const MEMBER: readonly Permission[] = [
  Permission.COMMUNITY_READ,
  Permission.LISTINGS_CREATE,
  Permission.LOANS_REQUEST,
  Permission.SHARE_POSTS_CREATE,
  Permission.CHAT_USE,
  Permission.REPORTS_CREATE,
];

const MODERATOR: readonly Permission[] = [
  ...MEMBER,
  Permission.MEMBERS_READ,
  Permission.LISTINGS_MODERATE,
  Permission.SHARE_POSTS_MODERATE,
  Permission.REPORTS_MANAGE,
  Permission.LOANS_RESOLVE_DISPUTES,
];

const ADMIN: readonly Permission[] = [
  ...MODERATOR,
  Permission.MEMBERS_APPROVE,
  Permission.MEMBERS_MANAGE,
  Permission.INVITES_MANAGE,
  Permission.CATEGORIES_MANAGE,
  Permission.COMMUNITY_SETTINGS_MANAGE,
  Permission.COMMUNITY_INSIGHTS_READ,
];

/** Community role → permissions inside that community. */
export const COMMUNITY_ROLE_PERMISSIONS: Readonly<
  Record<CommunityRole, readonly Permission[]>
> = { MEMBER, MODERATOR, ADMIN };

/** Platform-scoped permissions of a user (not tied to a community). */
export function platformPermissionsFor(
  platformRole: PlatformRole,
): Permission[] {
  return platformRole === 'SUPER_ADMIN'
    ? ALL_PERMISSIONS.filter(isPlatformPermission)
    : [];
}

/**
 * Permissions of a user inside one community. SUPER_ADMIN can act in every
 * community (support / moderation) even without a membership; everyone else
 * needs an ACTIVE membership.
 */
export function communityPermissionsFor(
  platformRole: PlatformRole,
  membership: { role: CommunityRole; status: MembershipStatus } | null,
): Permission[] {
  if (platformRole === 'SUPER_ADMIN')
    return ALL_PERMISSIONS.filter((p) => !isPlatformPermission(p));
  if (membership?.status !== 'ACTIVE') return [];
  return [...COMMUNITY_ROLE_PERMISSIONS[membership.role]];
}

/** Whether a signed-in user holds `permission` in a community (given their membership there). */
export function hasCommunityPermission(
  platformRole: PlatformRole,
  membership:
    { role: CommunityRole; status: MembershipStatus } | null | undefined,
  permission: Permission,
): boolean {
  return communityPermissionsFor(platformRole, membership ?? null).includes(
    permission,
  );
}
