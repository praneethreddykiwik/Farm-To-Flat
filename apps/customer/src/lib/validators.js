/**
 * One place for every field rule the app enforces, so login, address and profile all agree.
 * Each `check*` returns an error string (or null when ok); each `clean*` sanitises keystrokes
 * so the field can only ever hold a legal value. Mirror of the server's apps/api/src/lib/validators.js.
 */

// ── Indian mobile ─────────────────────────────────────────────────────────────
// A real, dialable Indian mobile: exactly 10 digits, starts 6–9 (TRAI series), and not a single
// repeated digit (6666666666 etc. are reserved/never issued). +91 / 0 prefixes are stripped first.
const REPEATED = /^(\d)\1{9}$/;

/** Keep only what a mobile field may contain: digits, max 10, dropping a leading 91/0. */
export function cleanMobile(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
  if (d.length > 10 && d.startsWith('0')) d = d.replace(/^0+/, '');
  return d.slice(0, 10);
}

export function checkMobile(raw) {
  const d = cleanMobile(raw);
  if (d.length === 0) return 'Enter your mobile number';
  if (d.length < 10) return 'Enter all 10 digits';
  if (!/^[6-9]/.test(d)) return 'Indian numbers start with 6, 7, 8 or 9';
  if (REPEATED.test(d)) return 'Enter a real mobile number';
  return null;
}

export const isMobileValid = (raw) => checkMobile(raw) === null;

// ── OTP ───────────────────────────────────────────────────────────────────────
export const cleanOtp = (raw, len = 6) =>
  String(raw || '')
    .replace(/\D/g, '')
    .slice(0, len);

/**
 * The code a code field should hold after its text changed from `prev` to `raw` (15 Dec 2026).
 *
 * A plain "keep the digits, cut to six" was wrong in four ways seen on the OTP screen:
 *  - Pasting the whole WhatsApp message ("Your Fooducia code is 123456") gave nothing: the field's
 *    native six-character limit cut it to "Your F" before the digits were picked out. Fields that
 *    use this rule must not set `maxLength`; this does the limiting.
 *  - Pasting or auto-filling a code after a digit or two were already typed kept those digits and
 *    sent a wrong code ("12" + "123456" → "121234"), using up one of the three tries.
 *  - iOS sometimes inserts an auto-filled code twice ("123456123456").
 *  - A tap on the boxes could move the hidden cursor before the digits, so the next digit went in
 *    first ("12", tap, "9" → "912").
 *
 * So: when what was just added holds a whole code (six digits standing on their own, or exactly six
 * digits in all, as in "123 456"), it replaces whatever was there. Otherwise typed digits go on the
 * END, wherever the cursor was (the boxes fill left to right), and anything past the length is
 * dropped.
 *
 * @param {string} prev  the code the field held (digits only)
 * @param {string} raw   the field's new text
 * @param {number} [len]
 */
export function nextOtp(prev, raw, len = 6) {
  const before = String(prev || '');
  const text = String(raw ?? '');
  if (text.length <= before.length) return cleanOtp(text, len); // a deletion, or nothing added
  // Find what was inserted: `before` is still there, split around one new piece (at its end when
  // the cursor was where it should be). If not (a selection typed or pasted over), all of it is new.
  let at = 0;
  while (at < before.length && text[at] === before[at]) at += 1;
  const rest = before.slice(at);
  const inserted = text.endsWith(rest);
  const added = inserted ? text.slice(at, text.length - rest.length) : text;
  const whole = added.match(new RegExp(`(?<!\\d)\\d{${len}}(?!\\d)`));
  if (whole) return whole[0];
  const addedDigits = added.replace(/\D/g, '');
  if (addedDigits.length === len) return addedDigits;
  return cleanOtp((inserted ? before : '') + addedDigits, len);
}

// ── Person name ───────────────────────────────────────────────────────────────
// Letters, spaces and the few marks real names use. No digits, no symbols, no emoji.
export function cleanName(raw, max = 40) {
  return (
    String(raw || '')
      // \p{M} too: Telugu and Hindi vowel signs are combining marks, not letters. Without it
      // "రాము" was saved as "రమ".
      .replace(/[^\p{L}\p{M}\s.'-]/gu, '')
      .replace(/\s{2,}/g, ' ')
      .slice(0, max)
  );
}

export function checkName(raw) {
  const v = String(raw || '').trim();
  if (v.length < 2) return 'Enter a name (at least 2 letters)';
  if (v.length > 40) return 'That name is too long';
  if (!/\p{L}/u.test(v)) return 'Enter a valid name';
  return null;
}

// ── Email (optional field) ────────────────────────────────────────────────────
export function checkEmail(raw) {
  const v = String(raw || '').trim();
  if (!v) return null; // optional
  if (v.length > 120) return 'That email is too long';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return 'Check that email address';
  return null;
}

// ── Flat / house number ───────────────────────────────────────────────────────
// Alphanumeric plus the separators flats use (1204, B-12, 3/4). Separators are INTERNAL only —
// a leading/trailing "-" or "/" is stripped so a negative like "-44" can never be entered. Max 12.
export function cleanFlat(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9/-]/g, '')
    .replace(/^[/-]+/, '') // no leading separator → blocks "-44"
    .replace(/[/-]+$/, '') // no trailing separator
    .slice(0, 12);
}
export function checkFlat(raw) {
  const v = cleanFlat(raw);
  if (!v) return 'Enter your flat number';
  // A purely numeric flat must be a positive number — reject "0" / "00".
  if (/^\d+$/.test(v) && Number(v) <= 0) return 'Enter a valid flat number';
  return null;
}

// ── Floor (required; a whole number, 0 = ground floor. Negatives cannot be typed.) ─────────────
// Required because the rider needs it: "flat 1204" says floor 12 in one tower and nothing at all in
// a block numbered by wing. It used to be optional AND refuse 0, so a ground-floor resident could
// only leave it blank — the one answer that tells the rider nothing.
export const cleanFloor = (raw) =>
  String(raw || '')
    .replace(/\D/g, '') // strips any "-", so a negative can't be entered
    .replace(/^0+(?=\d)/, '') // "07" → "7", but a lone "0" stays: that is the ground floor
    .slice(0, 3);
export function checkFloor(raw) {
  const v = cleanFloor(raw);
  if (!v) return 'Enter your floor';
  return null;
}
/** "0" → "Ground floor", "12" → "Floor 12". Null when there is none on record. */
export const floorLabel = (floor) =>
  floor === null || floor === undefined || floor === ''
    ? null
    : String(floor) === '0'
      ? 'Ground floor'
      : `Floor ${floor}`;

// ── Free text (landmark, notes) ───────────────────────────────────────────────
export const cleanText = (raw, max = 80) =>
  String(raw || '')
    .replace(/\s{2,}/g, ' ')
    .slice(0, max);

// ── Leaderboard display name (WP-17) ─────────────────────────────────────────
// Mirror of displayNameProblem in apps/api/src/lib/validators.js. Returns an i18n KEY (the screen
// says it in the reader's language) or null. Keep the two lists in step.
export const DISPLAY_NAME_MAX = 24;
const BLOCKED_WORDS = [
  'fuck',
  'shit',
  'bitch',
  'bastard',
  'asshole',
  'cunt',
  'whore',
  'slut',
  'chutiya',
  'chutia',
  'madarchod',
  'bhenchod',
  'behenchod',
  'bhosdi',
  'gandu',
  'randi',
  'harami',
  'lavda',
  'lauda',
  'dengey',
  'lanja',
];
const RESERVED = ['fooducia', 'admin', 'staff', 'support', 'official'];

export const cleanDisplayName = (raw) =>
  String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/** @returns {null | 'lbNameShort' | 'lbNameLong' | 'lbNameLink' | 'lbNamePhone' | 'lbNameChars' | 'lbNameRude' | 'lbNameReserved'} */
export function checkDisplayName(raw) {
  const s = cleanDisplayName(raw);
  if (s.length < 2) return 'lbNameShort';
  if (s.length > DISPLAY_NAME_MAX) return 'lbNameLong';
  if (/@/.test(s) || /(https?:|www\.|\.(com|in|net|org|co|io|me|app|xyz|link|ly)\b)/i.test(s))
    return 'lbNameLink';
  if ((s.match(/\d/g) || []).length > 3) return 'lbNamePhone';
  if (!/^[\p{L}\p{M}\p{N} .,'&-]+$/u.test(s)) return 'lbNameChars';
  const flat = s.toLowerCase().replace(/[^\p{L}\p{M}]/gu, '');
  if (BLOCKED_WORDS.some((w) => flat.includes(w))) return 'lbNameRude';
  if (RESERVED.some((w) => flat.includes(w))) return 'lbNameReserved';
  return null;
}
