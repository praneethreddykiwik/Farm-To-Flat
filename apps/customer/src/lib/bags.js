/**
 * Reusable bags with the household (Rapture7 Build List row 4) — the rule for the "Our bags with
 * you" card, kept out of the component so it can be tested without React Native.
 *
 * Show it when the business counts bags, the household has at least one, and the customer has not
 * already closed the card at this very count (a new delivery or a return brings it back).
 * @param {{ enabled?: boolean, withYou?: number|string } | undefined | null} data  GET /me/bags
 * @param {number|undefined|null} dismissedAt  the count the card was last closed at
 */
export const shouldShowBags = (data, dismissedAt) =>
  !!data?.enabled && Number(data?.withYou) > 0 && Number(dismissedAt) !== Number(data.withYou);
