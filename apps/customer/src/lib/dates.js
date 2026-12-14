import { t } from './i18n';
import { deviceLang } from './lang';

/**
 * Dates are always Asia/Kolkata. The device may be anywhere; delivery windows are not.
 * Kept dependency-free: Intl with a fixed timeZone is enough for P1 display needs.
 */
export const TZ = 'Asia/Kolkata';

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Day and month names for a reader in Hindi or Telugu (3 Dec 2026). Written out rather than asked
// of the phone: not every Android build carries these languages, and a missing one prints English
// on some phones and not others. Drafts, like the rest of the translations.
const DAY_SHORT_IN = {
  hi: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'],
  te: ['ఆది', 'సోమ', 'మంగళ', 'బుధ', 'గురు', 'శుక్ర', 'శని'],
};
const MONTH_SHORT_IN = {
  hi: ['जन', 'फ़र', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुल', 'अग', 'सित', 'अक्टू', 'नव', 'दिस'],
  te: [
    'జన',
    'ఫిబ్ర',
    'మార్చి',
    'ఏప్రి',
    'మే',
    'జూన్',
    'జూలై',
    'ఆగ',
    'సెప్టెం',
    'అక్టో',
    'నవం',
    'డిసెం',
  ],
};
const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** "2026-09-05" → Date at noon IST (avoids DST/offset edge cases on either side) */
export function parseISODate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 6, 30)); // 12:00 IST
}

/** @param {Date} date */
export function toISODate(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function todayISO() {
  return toISODate(new Date());
}

/** @param {string} iso @param {number} days */
export function addDaysISO(iso, days) {
  const d = parseISODate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toISODate(d);
}

/** Weekday index 0..6 in IST for an ISO date */
export function weekdayOf(iso) {
  return parseISODate(iso).getUTCDay();
}

/** @param {string} iso @param {string} [lang] the reader's language; the saved one when left out */
export function dayShort(iso, lang = deviceLang()) {
  return (DAY_SHORT_IN[lang] || DAY_SHORT)[weekdayOf(iso)];
}

/**
 * Short weekday name by number (0 = Sunday), for a row of day chips.
 * @param {number} d @param {string} [lang]
 */
export function weekdayShort(d, lang = deviceLang()) {
  return (DAY_SHORT_IN[lang] || DAY_SHORT)[d];
}

export function dayNumber(iso) {
  return Number(iso.slice(8, 10));
}

/** @param {string} iso @param {string} [lang] */
export function monthShort(iso, lang = deviceLang()) {
  return (MONTH_SHORT_IN[lang] || MONTH_SHORT)[Number(iso.slice(5, 7)) - 1];
}

/** "Sat, 6 Sep" */
export function formatDateShort(iso, lang = deviceLang()) {
  return `${dayShort(iso, lang)}, ${dayNumber(iso)} ${monthShort(iso, lang)}`;
}

/** Relative label used in window pickers: Today / Tomorrow / Sat 6 */
export function relativeDayLabel(iso) {
  const today = todayISO();
  if (iso === today) return 'Today';
  if (iso === addDaysISO(today, 1)) return 'Tomorrow';
  return `${dayShort(iso)} ${dayNumber(iso)}`;
}

/** @param {string|number|Date} ts */
export function formatDateTime(ts) {
  const d = new Date(ts);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: TZ,
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
}

/**
 * The two windows every community ran before they became operator-editable.
 *
 * This is now only a FALLBACK. A community defines its own list — it may run one window, or add an
 * afternoon one — and the API sends each window's `label` and `hours` alongside its key. Use
 * `windowLabel` / `windowHours` below rather than indexing this directly: they prefer what the
 * server said, fall back to this map for the two familiar keys, and for anything else derive a
 * readable name from the key itself ("LATE_NIGHT" → "Late night"), which is what keeps an app
 * build older than the operator's newest window from rendering a blank.
 */
export const WINDOWS = {
  MORNING: { key: 'MORNING', label: 'Morning', hours: '6:00 – 12:00', start: 6, end: 12 },
  EVENING: { key: 'EVENING', label: 'Evening', hours: '5:00 – 9:00 pm', start: 17, end: 21 },
};

/**
 * What to call a delivery window.
 * @param {string} key      the window key stored on the order, e.g. MORNING, AFTERNOON
 * @param {any} [w]         the window object from the API, when we have one (it carries `label`)
 * @param {string} [lang]   reader's language code; English when omitted
 */
export function windowLabel(key, w, lang) {
  // Translate the familiar windows, but never overwrite a name the operator chose themselves.
  // Keys are immutable once issued, so a MORNING window that now reads "Early run" has been
  // deliberately renamed — showing "ఉదయం" instead would be rewriting their words. We translate
  // only when the server's label is still the canonical English for that key.
  const canonical = WINDOWS[key]?.label;
  const serverLabel = w?.label;
  const translated = lang && lang !== 'en' ? t(`window${key}`, lang) : null;
  if (translated && translated !== `window${key}` && (!serverLabel || serverLabel === canonical))
    return translated;
  if (serverLabel) return serverLabel;
  if (canonical) return canonical;
  const s = String(key || '')
    .replace(/_/g, ' ')
    .trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : '';
}

/**
 * The delivery hours to show under a window's name, or '' when we don't know them — which is the
 * case for a past order whose window the operator has since removed. Callers render nothing rather
 * than guessing, because a wrong time at the door is worse than no time.
 */
/**
 * "6:00 – 12:00" → "6 am – 12 pm". Some windows come with 24-hour times and no am/pm, which reads
 * like a railway timetable on a delivery slot. Times already marked am/pm are left exactly as
 * they are.
 */
export function friendlyHours(hours) {
  const s = String(hours || '');
  if (!s || /\b(am|pm)\b/i.test(s)) return s;
  return s.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h, m) => {
    const H = Number(h);
    if (H > 23 || Number(m) > 59) return `${h}:${m}`;
    const suffix = H >= 12 && H < 24 ? 'pm' : 'am';
    const h12 = H % 12 === 0 ? 12 : H % 12;
    return m === '00' ? `${h12} ${suffix}` : `${h12}:${m} ${suffix}`;
  });
}

export function windowHours(key, w, lang) {
  const hours = friendlyHours(w?.hours || WINDOWS[key]?.hours || '');
  if (!hours || !lang || lang === 'en') return hours;
  // Only the am/pm markers are words; the digits and the dash read the same in every script.
  return hours.replace(/\bam\b/gi, t('amShort', lang)).replace(/\bpm\b/gi, t('pmShort', lang));
}

/**
 * The last time in a window's hours — "6:00 am – 12:00 pm" → "12:00 pm" — so the Delivered step
 * promises what the order's own window says. A fixed "By 11 AM" sat under a 6 am – 12 pm window
 * on the same screen. '' when the hours are unknown; the step then keeps its general hint.
 * @param {string} [hours]
 */
export function windowEnd(hours) {
  const parts = String(hours || '')
    .split(/\s*[–—-]\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

/**
 * A clock time such as "9 PM" or "3:45 AM" in the reader's script: only the am/pm marker is a word.
 * '' when there is no time, so callers fall back to their general text.
 * @param {string|null|undefined} clock
 * @param {string} [lang]
 */
export function clockIn(clock, lang) {
  const c = String(clock || '').trim();
  if (!c) return '';
  if (!lang || lang === 'en') return c;
  return c.replace(/\bam\b/gi, t('amShort', lang)).replace(/\bpm\b/gi, t('pmShort', lang));
}

/** An icon bucket for a window, from when it actually starts. '' falls back to the key. */
export function windowIsEarly(key, w) {
  const start = w?.start ? Number(String(w.start).slice(0, 2)) : WINDOWS[key]?.start;
  return start == null ? key === 'MORNING' : start < 15;
}

/**
 * Greeting by the IST hour, with an emoji that matches it. Morning starts at 4 — "Good morning"
 * with a sun at 1:30 at night read as a mistake — and the small hours get a moon.
 *   4–11 morning ☀️ · 12–16 afternoon 🌤️ · 17–21 evening 🌇 · 22–3 late 🌙
 * @param {Date} [now]
 * @returns {{ text: string, emoji: string }}
 */
export function greetingFor(now = new Date()) {
  // 'h23' so midnight is 0, never 24 (some engines print "24" for midnight with hour12: false).
  const h =
    Number(
      new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: 'numeric', hourCycle: 'h23' }).format(
        now,
      ),
    ) % 24;
  if (h >= 4 && h < 12) return { text: 'Good morning', emoji: '☀️' };
  if (h >= 12 && h < 17) return { text: 'Good afternoon', emoji: '🌤️' };
  if (h >= 17 && h < 22) return { text: 'Good evening', emoji: '🌇' };
  return { text: 'Good evening', emoji: '🌙' };
}

/** Greeting text by IST hour (kept for callers that only want the words). */
export function greeting() {
  return greetingFor().text;
}

/**
 * When an order arrives, as the end of a sentence: "Arrives this morning." / "Arrives tomorrow
 * morning." / "Arrives Sat, 14 Nov, morning." A window the operator has given a name of its own
 * ("Early run") keeps it: "today, early run" rather than the odd "this early run".
 * @param {string} iso  delivery date
 * @param {string} slot  the window's label, any case
 */
export function arrivalPhrase(iso, slot) {
  const s = String(slot || '').toLowerCase();
  const plain = /^(morning|afternoon|evening|night)$/.test(s);
  const day = relativeDayLabel(iso);
  if (day === 'Today') return plain ? `this ${s}` : `today, ${s}`;
  if (day === 'Tomorrow') return plain ? `tomorrow ${s}` : `tomorrow, ${s}`;
  return `${formatDateShort(iso)}, ${s}`;
}

/**
 * `arrivalPhrase` in the customer's language. English is untouched; Hindi and Telugu put the day
 * first and the window after it ("कल सुबह", "రేపు ఉదయం"), which reads naturally in both.
 * @param {string} iso  delivery date
 * @param {string} slot  the window's label, already in the chosen language
 * @param {string} [lang]
 */
export function arrivalWords(iso, slot, lang) {
  if (!lang || lang === 'en') return arrivalPhrase(iso, slot);
  const day = relativeDayLabel(iso);
  if (day === 'Today') return `${t('ordToday', lang)} ${slot}`;
  if (day === 'Tomorrow') return `${t('ordTomorrow', lang)} ${slot}`;
  return `${formatDateShort(iso)}, ${slot}`;
}
