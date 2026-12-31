/**
 * Shared field rules for request bodies — the server's copy of the app's validators, so a crafted
 * request can never store what the UI would refuse. Import these into route zod schemas.
 */
import { z } from 'zod';

const REPEATED = /^(\d)\1{9}$/;

/** A real, dialable Indian mobile: 10 digits, starts 6–9, not a single repeated digit. */
export const mobile = z
  .string()
  .transform((s) => {
    let d = String(s).replace(/\D/g, '');
    if (d.length > 10 && d.startsWith('91')) d = d.slice(2); // country code
    if (d.length > 10 && d.startsWith('0')) d = d.replace(/^0+/, ''); // trunk prefix
    return d;
  })
  .refine((d) => /^[6-9]\d{9}$/.test(d) && !REPEATED.test(d), {
    message: 'Enter a valid 10-digit Indian mobile number.',
  });

/**
 * The numbers named in DEV_OTP_ALLOWLIST, read the way a typed mobile is read.
 *
 * Entries used to be compared exactly as written, so "+91 98765 00077", "919876500077" or
 * "09876500077" in the Render dashboard never matched the 10-digit number the app sends, and the
 * fixed code was refused for the very number App Review was given (Guideline 2.1 rejection,
 * 18 Dec 2026). Each entry now goes through the same rule as the sign-in form; anything that still
 * is not a valid mobile is counted so the operator panel can say so.
 * @returns {{ numbers: Set<string>, invalid: number }}
 */
export function parseOtpAllowlist(raw) {
  const numbers = new Set();
  let invalid = 0;
  for (const entry of String(raw || '').split(/[,;\n]/)) {
    if (!entry.trim()) continue;
    const r = mobile.safeParse(entry);
    if (r.success) numbers.add(r.data);
    else invalid += 1;
  }
  return { numbers, invalid };
}

export const personName = z
  .string()
  .trim()
  .min(2, 'Name is too short')
  .max(40, 'Name is too long')
  // \p{M} as well as \p{L}: Telugu and Hindi write vowels as combining marks, so letters alone
  // refused (or, in the app, silently stripped) most Indian-script names.
  .regex(/^[\p{L}\p{M}\s.'-]+$/u, 'Name has invalid characters');

export const email = z.string().trim().email('Invalid email').max(120);

export const flat = z
  .string()
  .trim()
  .min(1, 'Flat number required')
  .max(12, 'Flat number too long')
  // Separators ("-", "/") are INTERNAL only (B-12, 3/4) — a leading/trailing one is rejected, so a
  // negative like "-44" can never be stored.
  .regex(/^[A-Za-z0-9]+([/-][A-Za-z0-9]+)*$/, 'Enter a valid flat number')
  // A purely numeric flat must be > 0 — rejects "0" / "00".
  .refine((v) => !/^\d+$/.test(v) || Number(v) > 0, 'Flat number must be greater than 0');

// A whole number from 0 up; negatives and "007" are rejected. 0 IS a floor here: it is how a
// ground-floor flat is written, and refusing it left those residents no honest answer once the app
// started asking everyone for their floor.
//
// Still optional at this layer, on purpose. The app now insists on a floor, but the builds already
// on phones send none when the field is left blank, and a rule tightened here would stop those
// customers saving an address at all until they update.
export const floor = z
  .string()
  .trim()
  .max(3)
  .regex(/^(0|[1-9]\d*)?$/, 'Floor must be a number — 0 for the ground floor');

export const shortText = (max = 80) => z.string().trim().max(max);

// A key-value object (zod record) that refuses the three keys a later merge or property write could
// use to reach Object.prototype — __proto__, constructor, prototype (prototype-pollution hardening,
// CWE-1321). Use it instead of a bare z.record() wherever request JSON becomes a free-form object
// (e.g. the AI diet profile), so a crafted key is rejected at the edge rather than trusted downstream.
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Check the RAW input's own keys before zod touches it. Two reasons this runs first (z.unknown →
// refine → pipe) rather than as a check on the parsed result: (1) zod's record rebuild drops a
// __proto__ key (assigning out['__proto__'] sets the prototype, not an own key), so a check on the
// output can't see it; (2) zod's record key iteration skips __proto__ outright. getOwnPropertyNames
// on a JSON.parse'd body does list __proto__/constructor/prototype, so this catches all three. The
// pipe then validates the object as a normal string-keyed record of valueSchema.
export const safeRecord = (valueSchema = z.any()) =>
  z
    .unknown()
    .refine(
      (v) =>
        !v ||
        typeof v !== 'object' ||
        Array.isArray(v) ||
        Object.getOwnPropertyNames(v).every((k) => !UNSAFE_OBJECT_KEYS.has(k)),
      { message: 'Reserved key not allowed' },
    )
    .pipe(z.record(z.string().max(120), valueSchema));

// ── Leaderboard display name (WP-17, 29a) ────────────────────────────────────
// The one name other households see on the community board. The app has the same rules
// (apps/customer/src/lib/validators.js checkDisplayName), so a crafted request cannot store what
// the screen would refuse. Kept deliberately plain: it must never carry a way to reach someone.
export const DISPLAY_NAME_MIN = 2;
export const DISPLAY_NAME_MAX = 24;
// Strong words only, matched as whole words or inside a word where they cannot be innocent. A short
// list on purpose: a long one refuses real names (the Scunthorpe problem). Operators can still hide
// a name from the admin.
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

/** Spaces collapsed and trimmed — what is stored and shown. */
export const cleanDisplayName = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Why this display name cannot be used, or null when it can. Plain sentences: the app shows them.
 * @param {string} raw
 */
export function displayNameProblem(raw) {
  const s = cleanDisplayName(raw);
  if (s.length < DISPLAY_NAME_MIN) return 'Use at least 2 letters.';
  if (s.length > DISPLAY_NAME_MAX) return `Keep it to ${DISPLAY_NAME_MAX} characters.`;
  if (/@/.test(s) || /(https?:|www\.|\.(com|in|net|org|co|io|me|app|xyz|link|ly)\b)/i.test(s))
    return 'Leave out email addresses and links.';
  if ((s.match(/\d/g) || []).length > 3) return 'Leave out phone numbers.';
  if (!/^[\p{L}\p{M}\p{N} .,'&-]+$/u.test(s))
    return "Use letters, numbers, spaces and . , ' & - only.";
  const flat = s.toLowerCase().replace(/[^\p{L}\p{M}]/gu, '');
  if (BLOCKED_WORDS.some((w) => flat.includes(w))) return 'Please choose a friendlier name.';
  if (RESERVED.some((w) => flat.includes(w))) return 'That name is reserved. Choose another.';
  return null;
}

export const displayName = z
  .string()
  .transform(cleanDisplayName)
  .superRefine((v, ctx) => {
    const why = displayNameProblem(v);
    if (why) ctx.addIssue({ code: 'custom', message: why });
  });
