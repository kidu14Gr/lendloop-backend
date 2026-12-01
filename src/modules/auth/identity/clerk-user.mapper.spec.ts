import {
  defaultDisplayName,
  profileFromClerkUserJson,
} from './clerk-user.mapper.js';

const base = {
  id: 'user_1',
  email_addresses: [
    { id: 'e1', email_address: 'Other@Example.com' },
    { id: 'e2', email_address: '  Abebe@Example.COM ' },
  ],
  primary_email_address_id: 'e2',
  phone_numbers: [{ id: 'p1', phone_number: '+251911234567' }],
  primary_phone_number_id: 'p1',
  first_name: 'Abebe',
  last_name: 'Kebede',
  username: null,
  image_url: 'https://img.clerk.com/a.png',
  updated_at: 1_764_000_000_000,
  extra_field_we_ignore: true,
};

describe('profileFromClerkUserJson', () => {
  it('maps the primary email (lower-cased) and phone', () => {
    expect(profileFromClerkUserJson(base)).toEqual({
      externalId: 'user_1',
      email: 'abebe@example.com',
      phone: '+251911234567',
      firstName: 'Abebe',
      lastName: 'Kebede',
      username: null,
      avatarUrl: 'https://img.clerk.com/a.png',
      updatedAt: new Date(1_764_000_000_000),
    });
  });

  it('supports phone-only sign-ups', () => {
    const profile = profileFromClerkUserJson({
      ...base,
      email_addresses: [],
      primary_email_address_id: null,
    });
    expect(profile.email).toBeNull();
    expect(profile.phone).toBe('+251911234567');
  });

  it('drops phone numbers that are not E.164', () => {
    const profile = profileFromClerkUserJson({
      ...base,
      phone_numbers: [{ id: 'p1', phone_number: '0911 23 45 67' }],
    });
    expect(profile.phone).toBeNull();
  });

  it('rejects payloads without an id', () => {
    expect(() => profileFromClerkUserJson({ updated_at: 1 })).toThrow();
  });
});

describe('defaultDisplayName', () => {
  const profile = profileFromClerkUserJson(base);

  it('prefers the full name, then username, then email local part', () => {
    expect(defaultDisplayName(profile)).toBe('Abebe Kebede');
    expect(
      defaultDisplayName({
        ...profile,
        firstName: null,
        lastName: null,
        username: 'abebe_k',
      }),
    ).toBe('abebe_k');
    expect(
      defaultDisplayName({ ...profile, firstName: null, lastName: null }),
    ).toBe('abebe');
    expect(
      defaultDisplayName({
        ...profile,
        firstName: null,
        lastName: null,
        email: null,
      }),
    ).toBe('Neighbor');
  });
});
