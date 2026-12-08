/**
 * The two sign-up questions (Build List rows 2 and 25), as plain rules the screen follows and the
 * tests can check without a phone:
 *
 *   1. "Where do you buy vegetables today?" — first, right after the customer joins a community;
 *      asked once (the server says when), one tap or the X.
 *   2. Notifications + WhatsApp — the reason screen before the phone's own prompt; once per account
 *      (the server remembers the answer) and once per phone (so a failed save never loops).
 */
import { t } from './i18n';

/**
 * Which question to show now, or null.
 * @param {{ eligible: boolean, consentRequired: boolean, source?: { ask?: boolean } | null, sourceDone: boolean, prefs?: { asked?: boolean } | null, contactDone: boolean, askedOnPhone: boolean }} s
 * @returns {'source'|'contact'|null}
 */
export function nextStep(s) {
  if (!s.eligible || s.consentRequired) return null;
  if (s.source?.ask && !s.sourceDone) return 'source';
  if (s.prefs && !s.prefs.asked && !s.contactDone && !s.askedOnPhone) return 'contact';
  return null;
}

/**
 * An answer's words in the reader's language. The built-in answers are translated; one the admin
 * reworded or added is shown exactly as the admin typed it.
 * @param {{ key: string, label: string }} o
 * @param {string} lang
 */
export function sourceLabel(o, lang) {
  const k = `cs_${o.key}`;
  const en = t(k, 'en');
  if (en === k || en !== o.label) return o.label;
  return t(k, lang);
}

/**
 * The phone's permission changed since the server last heard (switched on in the phone's settings,
 * or off). Returns what to tell the server, or null. Only once the customer has answered: an
 * unanswered account gets the reason screen instead.
 * @param {string|null|undefined} saved  'granted' | 'denied' | 'not_now' | null
 * @param {string|null|undefined} os     'granted' | 'denied' | 'undetermined'
 * @returns {'granted'|'denied'|null}
 */
export function permissionSync(saved, os) {
  if (!saved || !os) return null;
  if (os === 'granted' && saved !== 'granted') return 'granted';
  if (os === 'denied' && saved === 'granted') return 'denied';
  return null;
}

/** The kv key that marks the contact question as asked for one account on this phone. */
export const contactAskedKey = (customerId) => `onboarding.contactAsked.${customerId || 'unknown'}`;
