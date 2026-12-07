/**
 * How a price's unit is written after the rupees: "₹40 /kg", "₹12 /pc".
 *
 * One table for the shelf, the basket and the add-to-order sheet. Each kept its own: the basket
 * printed the server's code lower-cased ("/piece" where the shelf said "/pc"), and the sheet had no
 * entry for DOZEN or PACK, so eggs and packs showed a price with no unit at all.
 * Units are the server's own list (apps/api routes/admin/products.js): KG, BUNCH, PIECE, DOZEN, PACK.
 */
export const UNIT_SUFFIX = {
  KG: '/kg',
  BUNCH: '/bunch',
  PIECE: '/pc',
  DOZEN: '/dozen',
  PACK: '/pack',
};

/** @param {string|null|undefined} unit @returns {string} '' for a unit we do not know */
export const unitSuffix = (unit) => UNIT_SUFFIX[unit] || '';
