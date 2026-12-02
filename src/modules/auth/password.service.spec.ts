import { PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const passwords = new PasswordService();

  it('hashes with argon2id and verifies', async () => {
    const hash = await passwords.hash('Correct horse 42');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    await expect(passwords.verify(hash, 'Correct horse 42')).resolves.toBe(
      true,
    );
    await expect(passwords.verify(hash, 'wrong')).resolves.toBe(false);
    await expect(passwords.verify('not-a-hash', 'x')).resolves.toBe(false);
    expect(passwords.needsRehash(hash)).toBe(false);
  });

  it('dummy verification always fails', async () => {
    await expect(passwords.verifyDummy('anything')).resolves.toBe(false);
  });

  it.each([
    ['password123', 'common'],
    ['Ethiopia', 'common'],
    ['aaaaaaaa', 'repetitive'],
    ['1234567890xy', 'repetitive'],
  ])('rejects %s (%s)', (password, reason) => {
    expect(passwords.weakness(password)).toBe(reason);
  });

  it('rejects passwords containing the email or phone', () => {
    expect(passwords.weakness('almaz2024!', ['almaz@gmail.com'])).toBe(
      'contains_identifier',
    );
    expect(passwords.weakness('x911234567', ['+251911234567'])).toBeNull();
    expect(passwords.weakness('251911234567x', ['+251911234567'])).toBe(
      'contains_identifier',
    );
  });

  it('accepts a reasonable password', () => {
    expect(
      passwords.weakness('Bole-coffee-2026', ['almaz@gmail.com']),
    ).toBeNull();
  });
});
