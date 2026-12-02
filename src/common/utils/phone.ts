/**
 * Phone numbers are stored in E.164 (`+251911234567`). Users type them in
 * many ways; Ethiopian local formats are accepted:
 *   0911 23 45 67 · 911234567 · +251-911-234567 · 251911234567
 * Returns null when it can't be a valid number.
 */
export function normalizePhone(
  input: string,
  defaultCountryCode = '251',
): string | null {
  const digits = input.replace(/[\s().-]/g, '');
  let e164: string;
  if (digits.startsWith('+')) e164 = digits;
  else if (digits.startsWith('00')) e164 = `+${digits.slice(2)}`;
  else if (digits.startsWith(defaultCountryCode) && digits.length > 10)
    e164 = `+${digits}`;
  else if (digits.startsWith('0'))
    e164 = `+${defaultCountryCode}${digits.slice(1)}`;
  else e164 = `+${defaultCountryCode}${digits}`;

  if (!/^\+[1-9][0-9]{6,14}$/.test(e164)) return null;
  // Ethiopian mobile numbers: +251 9… or +251 7… followed by 8 digits.
  if (e164.startsWith('+251') && !/^\+251[79][0-9]{8}$/.test(e164)) return null;
  return e164;
}

/** `+251911234567` → `+251 9•• ••• •67` (for "we sent a code to…"). */
export function maskPhone(e164: string): string {
  return `${e164.slice(0, 4)} ${e164.slice(4, 5)}•• ••• •${e164.slice(-2)}`;
}

/** `abebe.k@gmail.com` → `ab•••@gmail.com`. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 2)}${'•'.repeat(Math.max(1, Math.min(4, local.length - 2)))}@${domain}`;
}
