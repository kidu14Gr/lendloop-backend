import { maskEmail, maskPhone, normalizePhone } from './phone.js';

describe('normalizePhone', () => {
  it.each([
    ['0911234567', '+251911234567'],
    ['0911 23 45 67', '+251911234567'],
    ['911234567', '+251911234567'],
    ['+251-911-234567', '+251911234567'],
    ['251911234567', '+251911234567'],
    ['00251911234567', '+251911234567'],
    ['0711234567', '+251711234567'],
    ['+14155552671', '+14155552671'],
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  it.each(['12', '0111234567', 'abc', '+251911', ''])('rejects %s', (input) => {
    expect(normalizePhone(input)).toBeNull();
  });
});

describe('masking', () => {
  it('hides most of the destination', () => {
    expect(maskPhone('+251911234567')).toBe('+251 9•• ••• •67');
    expect(maskEmail('abebe.k@gmail.com')).toBe('ab••••@gmail.com');
    expect(maskEmail('ab@x.et')).toBe('ab•@x.et');
  });
});
