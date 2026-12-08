/**
 * The meal-time reminder's use of the general Dynamic Island card. Does nothing where there is no
 * card (Android, Expo Go, tests, older iPhone builds). Rules: lib/mealIsland.js.
 */
import { islandCard, syncScheduledCards } from './islandCardNative';
import { MEAL_KIND, mealCardId, parseMealCardId, splitReminders } from './mealIsland';

/**
 * Give the soonest reminders to the Dynamic Island and say which ones it took.
 *
 * @param {any[]} reminders  planReminders' answer
 * @param {{ now: Date, mealsByDate?: Record<string, any[]>, logged?: Record<string, string[]> }} input
 * @param {boolean} allowed  this person may get cards (lib/mealIsland.js)
 * @returns {Promise<Set<string>>} ids of reminders a card answers for: those get no notification
 */
export async function coverWithIsland(reminders, input, allowed) {
  // No module: not a single native call, and the caller schedules exactly what it always has.
  if (!islandCard.available()) return new Set();
  const { cards } = splitReminders({
    reminders,
    mealsByDate: input.mealsByDate,
    // Whether the phone can do it is checked again inside, at the moment of asking.
    island: { allowed: !!allowed, supported: true, canSchedule: true },
  });
  const done = Object.entries(input.logged || {}).flatMap(([date, slots]) =>
    (slots || []).map((slot) => mealCardId(date, slot)),
  );
  const covered = await syncScheduledCards(MEAL_KIND, cards, { done, now: input.now.getTime() });
  return new Set(cards.filter((c) => covered.has(c.id)).map((c) => c.reminderId));
}

export const mealIsland = {
  available: () => islandCard.available(),
  supported: () => islandCard.supported(),
  /** Put a meal's card up now ("Show on Dynamic Island"). */
  showNow: (card) => islandCard.start(card),
  /** A meal was logged: its card goes. */
  end: (date, slot) => islandCard.end(MEAL_KIND, mealCardId(date, slot)),
  /** Signed out, or no longer someone who gets the card. */
  endAll: () => islandCard.end(MEAL_KIND),
  /** Reminders switched off: none to come; one on screen stays. */
  endWaiting: () => islandCard.endWaiting(MEAL_KIND),
};

export { parseMealCardId };

/** "Show on Dynamic Island" in the tracker asks the root hook to put the next meal's card up now. */
const askers = new Set();
export const onMealIslandAsked = (fn) => {
  askers.add(fn);
  return () => {
    askers.delete(fn);
  };
};
export const askForMealIsland = () => askers.forEach((fn) => fn());
