/**
 * Meal planner: "Just me" or "My family" (Rapture7 Build List row 8, 9 Dec 2026).
 *
 * Owner: "we take the number of children and adults at the beginning for the weightage; use this
 * for family purpose in the meal planner, so a household plans for a whole 4-member family."
 *
 * What is kept, per account (OpsRecord kind `plannerHousehold`, id = customerId): the mode and two
 * whole numbers. Never names, ages or anything else about the people.
 *
 * How a family plan is sized — one documented rule, used by the server prompt and by the app:
 *   - the model writes every meal for ONE adult portion, so the calories and protein the app
 *     shows stay per person (a family plan does not quadruple anyone's target);
 *   - the shopping list multiplies those grams by the PORTION FACTOR:
 *         factor = adults + children × childPortion
 *     childPortion is the share of an adult portion a child eats. Default 0.6 (a kitchen rule of
 *     thumb, not a nutrition target), changeable in the admin: settings `planner.childPortion`,
 *     0.3 to 1.
 *   e.g. 2 adults + 2 children at 0.6 → 2 + 1.2 = 3.2 adult portions.
 */

export const CHILD_PORTION_DEFAULT = 0.6;
export const CHILD_PORTION_MIN = 0.3;
export const CHILD_PORTION_MAX = 1;
export const MAX_ADULTS = 12;
export const MAX_CHILDREN = 12;

/** A saved or requested household made safe. Personal mode carries no counts. */
export function cleanPlannerHousehold(h) {
  if (!h || (h.mode !== 'family' && h.mode !== 'personal')) return { mode: 'personal' };
  if (h.mode === 'personal') return { mode: 'personal' };
  const adults = Math.min(MAX_ADULTS, Math.max(1, Math.round(Number(h.adults) || 1)));
  const children = Math.min(MAX_CHILDREN, Math.max(0, Math.round(Number(h.children) || 0)));
  return { mode: 'family', adults, children };
}

/** The child share from the admin setting, clamped to its allowed range. */
export function childPortionOf(setting) {
  const n = Number(setting);
  if (!Number.isFinite(n)) return CHILD_PORTION_DEFAULT;
  return Math.min(CHILD_PORTION_MAX, Math.max(CHILD_PORTION_MIN, n));
}

/** How many adult portions the plan's grams are multiplied by. Personal → 1. Two decimals. */
export function portionFactor(h, childPortion = CHILD_PORTION_DEFAULT) {
  const c = cleanPlannerHousehold(h);
  if (c.mode !== 'family') return 1;
  return Math.round((c.adults + c.children * childPortionOf(childPortion)) * 100) / 100;
}

/** What the app is told about the household the plan was made for. */
export function householdForReply(h, childPortion) {
  const c = cleanPlannerHousehold(h);
  const share = childPortionOf(childPortion);
  return { ...c, childPortion: share, portionFactor: portionFactor(c, share) };
}

/**
 * The sentence the planner's system prompt gets for a family. Grams stay per ONE adult portion —
 * the app scales the shopping list — so the per-person numbers remain true.
 */
export function familyClause(h, childPortion) {
  const c = cleanPlannerHousehold(h);
  if (c.mode !== 'family') return '';
  const share = childPortionOf(childPortion);
  const kids = c.children
    ? ` and ${c.children} ${c.children === 1 ? 'child' : 'children'} (a child eats about ${share} of an adult portion)`
    : '';
  return [
    `This plan feeds a household of ${c.adults} ${c.adults === 1 ? 'adult' : 'adults'}${kids}, eating together.`,
    'Choose dishes the whole household can share' +
      (c.children ? ', mild enough for children' : '') +
      '.',
    'Still give every "grams" figure for ONE adult portion — the app multiplies the shopping list for the household and keeps calories per person.',
  ].join(' ');
}
