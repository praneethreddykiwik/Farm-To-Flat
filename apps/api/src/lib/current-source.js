/**
 * "Where do you buy vegetables today?" (App Build List row 25; Tracking Event List
 * `current_source_answered`, property `current_source`).
 *
 * One quick question, asked once, right after a customer registers into their community — one tap,
 * or closed with the X. The answer is stored on the household (OpsRecord kind 'currentSource', keyed
 * by the account id) and the Friday report groups "second order within 30 days" by it (report D6),
 * which is how Rapture7 sizes each buyer group: the community vendor's customers, the app users,
 * the supermarket shoppers.
 *
 * The answers and the on/off switch are a settings document (`currentSource`), edited in the admin
 * (Friday report → Settings) like the "How did you hear about Fooducia?" answers. Reports group by
 * the key, so a used answer is switched off rather than deleted.
 *
 * Writes are SOFT (putOpsSoft): a survey answer must never be the reason the app misbehaves.
 */
import { getOps, getSettings, listOps, putOpsSoft } from '../ops-store.js';

/** Built-in labels, so an answer given before an admin edit still reads correctly. */
export const CURRENT_SOURCE_LABELS = {
  COMMUNITY_VENDOR: 'The vendor in my community',
  VEG_APP: 'A vegetable app',
  SUPERMARKET: 'A supermarket or market',
  OTHER: 'Somewhere else',
};

/** Every key ever offered → its label (built-ins plus the admin's own answers). */
export function currentSourceLabels() {
  const m = { ...CURRENT_SOURCE_LABELS };
  for (const o of getSettings('currentSource').options || []) m[o.key] = o.label;
  return m;
}

/** The answers the app shows right now. */
export const currentSourceOptions = () =>
  (getSettings('currentSource').options || [])
    .filter((o) => o.enabled !== false)
    .map(({ key, label }) => ({ key, label }));

/** Longest "Somewhere else" text kept: a shop's name, not an essay. */
export const OTHER_TEXT_MAX = 120;

/**
 * What a customer typed after "Somewhere else", made safe to store and show: control characters and
 * angle brackets out, spaces collapsed, cut to OTHER_TEXT_MAX. Empty → null.
 * @param {unknown} v
 */
export function cleanOtherText(v) {
  if (typeof v !== 'string') return null;
  const t = v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, OTHER_TEXT_MAX)
    .trim();
  return t || null;
}

/** @returns {{ customerId: string, answer: string|null, dismissed: boolean, at: string, communityId: string|null, otherText?: string|null } | null} */
export const currentSourceOf = (customerId) =>
  (customerId && getOps('currentSource', customerId)) || null;

/** Should the app ask this customer now? Only once, and only while the admin has it switched on. */
export function shouldAskCurrentSource(customerId) {
  if (getSettings('currentSource').enabled === false) return false;
  if (currentSourceOf(customerId)) return false;
  return currentSourceOptions().length > 0;
}

/**
 * Record the answer, or the X (answer null = dismissed; never asked again either way). With
 * "Somewhere else" (key OTHER) the customer may type where; that text is kept only with OTHER.
 * @param {string} customerId
 * @param {{ answer: string|null, communityId?: string|null, otherText?: string|null }} input
 * @returns {{ ok: true, record: any } | { error: { status: number, code: string, message: string } }}
 */
export function recordCurrentSource(customerId, { answer, communityId = null, otherText = null }) {
  if (answer != null && !currentSourceOptions().some((o) => o.key === answer))
    return {
      error: {
        status: 422,
        code: 'VALIDATION',
        message: 'Please pick one of the answers shown.',
      },
    };
  const prev = currentSourceOf(customerId);
  // An answer already given is not replaced by a later X (two phones, or a double tap).
  if (prev?.answer && answer == null) return { ok: true, record: prev };
  const record = putOpsSoft('currentSource', customerId, {
    customerId,
    answer: answer ?? null,
    dismissed: answer == null,
    at: new Date().toISOString(),
    communityId: communityId || null,
    otherText: answer === 'OTHER' ? cleanOtherText(otherText) : null,
  });
  return { ok: true, record };
}

/** Label of a household's answer, for reports. */
export function currentSourceLabelOf(customerId) {
  const r = currentSourceOf(customerId);
  if (!r) return 'Not asked yet';
  if (!r.answer) return 'Skipped the question';
  const label = currentSourceLabels()[r.answer] || r.answer;
  return r.otherText ? `${label}: “${r.otherText}”` : label;
}

/** Answers so far, by label (counts only). */
export function currentSourceCounts() {
  const labels = currentSourceLabels();
  const m = new Map();
  for (const r of listOps('currentSource')) {
    const k = r.answer ? labels[r.answer] || r.answer : 'Skipped the question';
    m.set(k, (m.get(k) || 0) + 1);
  }
  return [...m].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n);
}

/**
 * Every answer so far for the admin: counts by answer, and the newest answers with what was typed
 * after "Somewhere else". Only the community and the date go with each row: no name or number.
 * @param {(id: string) => string|null} communityName
 * @param {number} [limit]
 */
export function currentSourceAnswers(communityName, limit = 200) {
  const labels = currentSourceLabels();
  const all = listOps('currentSource')
    .slice()
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return {
    total: all.length,
    counts: currentSourceCounts(),
    recent: all.slice(0, limit).map((r) => ({
      at: r.at,
      answer: r.answer ?? null,
      label: r.answer ? labels[r.answer] || r.answer : 'Skipped the question',
      otherText: r.otherText || null,
      community: (r.communityId && communityName(r.communityId)) || null,
    })),
  };
}

/** On account erasure: the typed words go, the answer itself stays as an anonymous count. */
export async function forgetCurrentSourceText(customerId) {
  const r = currentSourceOf(customerId);
  if (r?.otherText) putOpsSoft('currentSource', customerId, { ...r, otherText: null });
}
