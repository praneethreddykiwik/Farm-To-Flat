/**
 * "Dinner time" in the iPhone's Dynamic Island (8 Dec 2026): the meal-time reminder as a card that
 * sits in the island and on the Lock Screen, with its three answers on it, instead of a plain
 * notification. It is the first user of the general card (lib/islandCard.js): everything here —
 * the words, the buttons, when it shows and who sees it — is JavaScript, so it can change with an
 * over-the-air update. Pure: no React Native, no native module.
 *
 * The plain notification is the fallback everywhere a card cannot be promised: Android, iPhones
 * below iOS 26 (which cannot put a card up at a set time with the app closed), Live Activities
 * switched off, an iPhone build made before the card existed, and anyone outside the audience
 * below. A meal gets a card OR a notification, never both.
 */
import { MAX_WAITING_CARDS } from './islandCard';
import { SLOT_ORDER, SLOT_TIMES, slotInstant } from './mealSlots';

/** The general card's `kind` for a meal. Answers come back under it. */
export const MEAL_KIND = 'meal';

/**
 * Who gets the card. Super admin only for now (owner, 8 Dec 2026: "currently works for super
 * admin, later we'll shift it"). To widen it, change this one list (or this one function).
 */
export const MEAL_ISLAND_ROLES = ['SUPER_ADMIN'];

/** @param {string|null|undefined} role */
export const mealIslandRoleOk = (role) => MEAL_ISLAND_ROLES.includes(String(role || ''));

/**
 * How long after the meal's time the question is still worth asking. After it the card says so
 * and, the next time the app is opened, is taken down.
 */
export const MEAL_CARD_MS = 2 * 60 * 60 * 1000;

const SLOT_NAME = { breakfast: 'Breakfast', lunch: 'Lunch', snack: 'Snack', dinner: 'Dinner' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const mealCardId = (date, slot) => `${date}_${slot}`;

/** "2026-12-08_dinner" → { date, slot }, or null. */
export function parseMealCardId(id) {
  const [date, slot] = String(id || '').split('_');
  return DATE_RE.test(date) && SLOT_TIMES[slot] ? { date, slot } : null;
}

/**
 * The card for one meal: what it says and what its buttons do.
 * @param {{ id?: string, date: string, slot: string, at?: Date, title?: string, body?: string }} r
 *        a reminder from planReminders, or just a date and a slot
 * @param {Record<string, { slot: string, name?: string, kcal?: number }[]>} [mealsByDate]
 */
export function mealCard(r, mealsByDate = {}) {
  const at = r.at || slotInstant(r.date, r.slot);
  if (!at || !SLOT_NAME[r.slot]) return null;
  const meal = (mealsByDate[r.date] || []).find((m) => m.slot === r.slot);
  const dish = meal?.name ? String(meal.name).slice(0, 80) : null;
  const kcal = dish && meal.kcal ? `about ${Math.round(meal.kcal)} kcal` : null;
  const name = SLOT_NAME[r.slot];
  const screen = `/meal-checkin?date=${r.date}&slot=${r.slot}`;
  return {
    kind: MEAL_KIND,
    id: mealCardId(r.date, r.slot),
    title: `${name} time`,
    body: dish || 'Snap your plate',
    detail: kcal,
    pill: name,
    symbol: 'fork.knife',
    timeMs: at.getTime(),
    buttons: [
      {
        label: 'Snap my plate',
        style: 'primary',
        action: 'open',
        value: `${screen}&do=snap`,
        icon: 'camera.fill',
      },
      // With a planned dish, "I had it" is answered on the card. With none there is nothing to
      // have "had": the app asks what it was, as the reminder's own button does.
      dish
        ? { label: 'I had it', action: 'answer', value: 'had', done: 'Logged as planned' }
        : { label: 'I had it', action: 'open', value: `${screen}&do=had` },
      { label: 'Skipped it', action: 'answer', value: 'skipped', done: 'Marked as skipped' },
    ],
    afterAnswer: 'It will be in your tracker when you next open Fooducia.',
    staleButton: { label: 'Log it in the tracker', value: screen },
    tapRoute: screen,
    endsAtMs: at.getTime() + MEAL_CARD_MS,
    // The plain reminder for the same meal carries this identifier (lib/mealReminders.js).
    clearsNotification: `meal_${r.date}_${r.slot}`,
    // When to show it, and what iOS says when it opens by itself: the reminder's own words.
    startAtMs: at.getTime(),
    alertTitle: r.title || `${name} time — snap your plate`,
    alertBody:
      r.body || (dish ? `Planned: ${dish}${kcal ? ` (${kcal})` : ''}.` : 'Snap your plate.'),
  };
}

/**
 * Which reminders become cards and which stay notifications.
 *
 * @param {{
 *   reminders: any[],                       // planReminders' answer, in time order
 *   mealsByDate?: Record<string, any[]>,
 *   island: { allowed: boolean, supported: boolean, canSchedule: boolean, max?: number },
 * }} p
 * @returns {{ cards: any[], notify: any[] }}  `notify` IS `reminders` whenever no card is possible.
 *          Each card carries `reminderId`, the reminder it stands in for.
 */
export function splitReminders({ reminders, mealsByDate = {}, island }) {
  const max = island?.max ?? MAX_WAITING_CARDS;
  if (!island?.allowed || !island.supported || !island.canSchedule || !(max > 0))
    return { cards: [], notify: reminders };
  const soonest = [...reminders].sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, max);
  const cards = [];
  const taken = new Set();
  for (const r of soonest) {
    const card = mealCard(r, mealsByDate);
    if (!card) continue;
    cards.push({ ...card, reminderId: r.id });
    taken.add(r.id);
  }
  return { cards, notify: reminders.filter((r) => !taken.has(r.id)) };
}

/**
 * "Show on Dynamic Island": the meal to put up right now. The meal whose time it is (still inside
 * its two hours and not logged), else the next one today or on the days after.
 *
 * @param {{
 *   now: Date, dates: string[], mealsByDate?: Record<string, any[]>, defaultSlots?: string[],
 *   logged?: Record<string, string[]>,
 * }} p
 */
export function cardToShowNow({ now, dates, mealsByDate = {}, defaultSlots = [], logged = {} }) {
  const t = now.getTime();
  let next = null;
  for (const date of dates) {
    const planned = mealsByDate[date];
    const slots = planned?.length ? planned.map((m) => m.slot) : defaultSlots;
    for (const slot of SLOT_ORDER) {
      if (!slots.includes(slot) || (logged[date] || []).includes(slot)) continue;
      const at = slotInstant(date, slot);
      if (!at) continue;
      if (at.getTime() <= t && t < at.getTime() + MEAL_CARD_MS)
        return mealCard({ date, slot, at }, mealsByDate);
      if (at.getTime() > t && !next) next = { date, slot, at };
    }
  }
  if (next) return mealCard(next, mealsByDate);
  // Nothing planned and no "meals a day": still show something real, the next meal by the clock.
  for (const date of dates)
    for (const slot of SLOT_ORDER) {
      const at = slotInstant(date, slot);
      if (at && at.getTime() + MEAL_CARD_MS > t && !(logged[date] || []).includes(slot))
        return mealCard({ date, slot, at }, mealsByDate);
    }
  return null;
}

/**
 * A meal is logged once its day has come: the tracker's own rule for a day ahead ("You can log this
 * meal once the day comes"). A card put up by hand can be for tomorrow's first meal, and its
 * buttons must not record a meal nobody has eaten yet.
 */
export const mealDayHasCome = (date, today) => String(date) <= String(today);
export const NOT_YET = { title: 'Not yet', message: 'You can log this meal once the day comes.' };

/** The plan's dish, as every meal log carries it. Shared with the tracker screen. */
export const plannedLogFields = (planned) =>
  planned ? { mealName: planned.name, plannedKcal: Math.round(Number(planned.kcal) || 0) } : {};

/**
 * The request that records an answer pressed on a meal's card, or null when it must not be
 * recorded: the meal was logged some other way in the meantime (a parked "Skipped it" must never
 * overwrite a photo), "I had it" has no planned dish to stand for, its day has not come, or it is
 * not an answer a meal card gives.
 *
 * @param {{ id: string, value: string }} a  an answer from the general card
 * @param {{
 *   loggedSlots: string[], planned?: { name?: string, kcal?: number } | null, today?: string,
 * }} ctx
 */
export function logBodyForAnswer(a, { loggedSlots, planned, today }) {
  const meal = parseMealCardId(a?.id);
  if (!meal || (a.value !== 'had' && a.value !== 'skipped')) return null;
  if (today && !mealDayHasCome(meal.date, today)) return null;
  if ((loggedSlots || []).includes(meal.slot)) return null;
  if (a.value === 'had' && !planned?.name) return null;
  return {
    date: meal.date,
    slot: meal.slot,
    ...plannedLogFields(planned),
    mode: a.value === 'had' ? 'planned' : 'skipped',
  };
}
