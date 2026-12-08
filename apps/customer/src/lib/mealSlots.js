/**
 * The meals of a day and the clock time each one's reminder fires. Pure, and on its own so both the
 * notification (lib/mealReminders.js) and the Dynamic Island card (lib/mealIsland.js) read the same
 * table.
 */
export const SLOT_ORDER = ['breakfast', 'lunch', 'snack', 'dinner'];

/** 24h IST clock time per meal slot. All inside 9 am – 9 pm: no reminder ever lands at night. */
export const SLOT_TIMES = {
  breakfast: { hour: 9, minute: 0 },
  lunch: { hour: 13, minute: 30 },
  snack: { hour: 17, minute: 0 },
  dinner: { hour: 20, minute: 30 },
};

const IST_OFFSET_MIN = 330;

/** The instant a slot's reminder fires on an IST calendar date. */
export function slotInstant(dateISO, slot) {
  const t = SLOT_TIMES[slot];
  if (!t) return null;
  const [y, m, d] = dateISO.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, t.hour, t.minute) - IST_OFFSET_MIN * 60000);
}
