/**
 * Grower view helpers (M15–M18, R18/R19/R23). The grower's lists come from subscription-store
 * (growerSowingList, growerHarvestList, growerDeliveries, labelData) with NO household PII. This
 * module shapes them for one grower:
 *   - restricts every list to the packs assigned to that grower (R22; null = every pack);
 *   - attaches each pack's greens, and marks the two owner-blocked gaps clearly instead of inventing
 *     numbers — the grams of EACH green per size (R18), and whether the Ultimate box rotates its
 *     greens week to week (R19). Both are flagged so the screen can say "not set yet", never guess;
 *   - computes the two deadlines the spec gives (R23) and whether each is already overdue, so the
 *     grower sees the same clock the admin alert watches: sow by 12 noon on the sowing day, harvest
 *     by 9 PM the evening before delivery.
 */
import { istInstantMs } from './dates.js';
import { addDays } from './subscription-math.js';
import { PACK_BY_ID, GREEN_BY_KEY } from '../data/microgreens-packs.js';

/** R23 clock times, IST. Sow by noon on the sowing day; harvest by 9 PM the evening before delivery. */
export const SOW_DEADLINE = '12:00';
export const HARVEST_DEADLINE = '21:00';

/** The pack id that rotates its greens week to week (R19) — the one box whose weekly mix is unset. */
const ROTATING_PACK_ID = 'ultimate-wellness';

/**
 * The pack ids a grower may see, or null for "every pack". A grower with no `packs` set owns them
 * all (one grower at launch, R22). An unknown id is dropped so a stale assignment can't hide a pack.
 */
export function packIdsFor(grower) {
  const packs = grower?.packs;
  if (!Array.isArray(packs) || packs.length === 0) return null;
  const known = packs.filter((id) => PACK_BY_ID[id]);
  return known.length ? new Set(known) : null;
}

/** Keep only the rows whose pack this grower owns. `packSet` null = keep everything. */
export function filterByPacks(rows, packSet) {
  if (!packSet) return rows;
  return rows.filter((r) => packSet.has(r.packId));
}

/** The grower's packs as {id, name}, for a header/filter chip. */
export function growerPacks(grower) {
  const set = packIdsFor(grower);
  return Object.values(PACK_BY_ID)
    .filter((p) => !set || set.has(p.id))
    .map((p) => ({ id: p.id, name: p.name }));
}

/**
 * The greens in a pack, plus the two gaps. `greens` is the owner-confirmed composition (names only);
 * `gramsPerGreen` is null because the grams of each green per size is not supplied yet (R18); and for
 * the one rotating pack `rotationConfigured` is false because this week's mix is not supplied yet
 * (R19). The screen reads these flags to show an honest "not set yet", never a made-up gram figure.
 */
export function packGreens(packId) {
  const pack = PACK_BY_ID[packId];
  const greens = (pack?.greens || []).map((key) => ({
    key,
    name: GREEN_BY_KEY[key]?.name || key,
  }));
  const rotating = packId === ROTATING_PACK_ID;
  return {
    greens,
    gramsPerGreen: null, // R18 — owner-blocked (grams of each green per size)
    gramsPerGreenAvailable: false,
    rotating,
    // R19 — the rotating box's week-to-week mix is not configured, so today it is the fixed wider mix.
    rotationConfigured: rotating ? false : null,
  };
}

/** Attach the pack's greens + gap flags to a row (sow / harvest / delivery). */
export const withGreens = (row) => ({ ...row, ...packGreens(row.packId) });

/**
 * A deadline + overdue flag for a sowing row: sow by 12 noon on the sowing `day`.
 * @param {string} day sowing day (ISO)
 * @param {number} now epoch ms
 */
export function sowDeadline(day, now = Date.now()) {
  const dueAtMs = istInstantMs(day, SOW_DEADLINE);
  return { deadline: SOW_DEADLINE, dueDate: day, overdue: now >= dueAtMs };
}

/**
 * A deadline + overdue flag for a harvest row: harvest by 9 PM the evening BEFORE the delivery day.
 * @param {string} deliveryDay delivery day (ISO)
 * @param {number} now epoch ms
 */
export function harvestDeadline(deliveryDay, now = Date.now()) {
  const eve = addDays(deliveryDay, -1);
  const dueAtMs = istInstantMs(eve, HARVEST_DEADLINE);
  return { deadline: HARVEST_DEADLINE, dueDate: eve, overdue: now >= dueAtMs };
}

