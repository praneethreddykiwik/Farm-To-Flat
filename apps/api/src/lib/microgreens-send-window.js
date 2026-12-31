/**
 * Send windows, quiet hours and the daily cap for microgreens subscription nudges (R26 / M10).
 *
 * The box→order cycle (subscription-cycle.js) runs hourly, and its date-based nudges — the
 * evening-before box + add-on prompt (M10), the renewal-due and lapsed reminders (M9/R12) — are
 * de-duped by a per-date key. So the FIRST hourly tick of a new IST day would fire them just after
 * midnight, and a naive "skip during quiet hours" guard would simply burn that one send (the key is
 * already marked) and silence the nudge for good.
 *
 * The fix is to decide WHEN each nudge may send, not just whether. A nudge is held on every tick
 * until the IST clock enters its send window; the per-date dedupe then lets it go out exactly once,
 * at a civil hour. Two policy rules wrap the windows:
 *   - R26 quiet hours: nothing pushes between 9:30 PM and 7:00 AM IST.
 *   - R26 / M10 daily cap: at most three subscription notifications reach a household in one day.
 *
 * These are product policy from the build spec, not owner-tunable settings, so they live here as
 * constants rather than in the admin store. The quiet-hours test reuses reminders.js so the
 * microgreens cycle and the vegetable cut-off reminders judge "quiet" by the exact same rule.
 */
import { inQuietHours } from './reminders.js';

/** R26: no subscription push between 9:30 PM and 7:00 AM IST. Shape matches inQuietHours(hhmm, s). */
export const MG_QUIET = { quietFrom: '21:30', quietTo: '07:00' };

/** R26 / M10: a household gets at most three subscription notifications in one IST day. */
export const MG_DAILY_CAP = 3;

/**
 * M10 — the evening-before box + vegetable add-on prompt: 17:00–20:30 IST. Late enough to read as
 * "your greens arrive tomorrow", early enough that an add-on still beats the 9 PM basket cut-off and
 * clears the 21:30 quiet band with room to spare.
 */
export const EVENING_WINDOW = { from: '17:00', to: '20:30' };

/**
 * R12 — renewal-due and lapsed reminders: 09:00–11:00 IST. R12 asks for these "on the morning of"
 * the renew-by date; a mid-morning window keeps them well clear of the 7 AM quiet-hours edge.
 */
export const MORNING_WINDOW = { from: '09:00', to: '11:00' };

const IST_OFFSET_MIN = 5 * 60 + 30;
const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

/** Current IST wall-clock as "HH:MM" for an epoch-ms instant. Injectable so the cycle is testable. */
export const istClock = (now = Date.now()) =>
  new Date(now + IST_OFFSET_MIN * 60e3).toISOString().slice(11, 16);

/** Is an IST "HH:MM" inside the half-open window [from, to)? Windows never wrap past midnight. */
export function inWindow(hhmm, win) {
  const t = toMin(hhmm);
  return t >= toMin(win.from) && t < toMin(win.to);
}

/**
 * May a microgreens nudge go out at IST clock `hhmm`? It must sit inside `win` AND clear quiet
 * hours. Keeping both means a mis-set window can never leak a push into the 9:30 PM–7 AM band.
 */
export function canSendNow(hhmm, win) {
  return inWindow(hhmm, win) && !inQuietHours(hhmm, MG_QUIET);
}
