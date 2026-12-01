import {
  ALL_PERMISSIONS,
  COMMUNITY_ROLE_PERMISSIONS,
  communityPermissionsFor,
  isPlatformPermission,
  Permission,
  platformPermissionsFor,
} from './permissions.js';

describe('permissions', () => {
  it('has unique permission values', () => {
    expect(new Set(ALL_PERMISSIONS).size).toBe(ALL_PERMISSIONS.length);
  });

  it('never grants platform permissions through a community role', () => {
    for (const perms of Object.values(COMMUNITY_ROLE_PERMISSIONS)) {
      expect(perms.some(isPlatformPermission)).toBe(false);
    }
  });

  it('builds roles as supersets: MEMBER ⊂ MODERATOR ⊂ ADMIN', () => {
    const { MEMBER, MODERATOR, ADMIN } = COMMUNITY_ROLE_PERMISSIONS;
    expect(MODERATOR).toEqual(expect.arrayContaining([...MEMBER]));
    expect(ADMIN).toEqual(expect.arrayContaining([...MODERATOR]));
    expect(MEMBER).not.toContain(Permission.MEMBERS_READ);
    expect(MODERATOR).not.toContain(Permission.MEMBERS_APPROVE);
    expect(ADMIN).toContain(Permission.MEMBERS_APPROVE);
  });

  it('gives platform permissions only to SUPER_ADMIN', () => {
    expect(platformPermissionsFor('USER')).toEqual([]);
    expect(platformPermissionsFor('SUPER_ADMIN')).toContain(
      Permission.PLATFORM_SETTINGS_MANAGE,
    );
  });

  it.each(['PENDING', 'REJECTED', 'SUSPENDED', 'LEFT'] as const)(
    'gives nothing to a %s membership',
    (status) => {
      expect(
        communityPermissionsFor('USER', { role: 'ADMIN', status }),
      ).toEqual([]);
    },
  );

  it('maps an ACTIVE membership to its role', () => {
    expect(
      communityPermissionsFor('USER', { role: 'MEMBER', status: 'ACTIVE' }),
    ).toEqual([...COMMUNITY_ROLE_PERMISSIONS.MEMBER]);
    expect(communityPermissionsFor('USER', null)).toEqual([]);
  });

  it('lets SUPER_ADMIN act in any community without membership', () => {
    const perms = communityPermissionsFor('SUPER_ADMIN', null);
    expect(perms).toContain(Permission.MEMBERS_APPROVE);
    expect(perms.some(isPlatformPermission)).toBe(false);
  });
});
