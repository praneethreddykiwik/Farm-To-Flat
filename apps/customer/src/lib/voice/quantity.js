/**
 * Spoken amounts → the quantity a product is sold in.
 *
 * Products are sold by KG (in steps of 0.25 or 0.5), BUNCH, PIECE, DOZEN or PACK, in steps of
 * `increment`, up to `dailyCap`. People say "half kilo", "250 grams", "2 bunches", "6 bananas",
 * "a dozen", or just "2". This works out what they meant and rounds it to something the product can
 * be bought in.
 *
 * With no amount at all, the household decides: if the shopper has said how many eat at home, one
 * meal's worth for them (lib/household.js), else half a kilo or one of whatever it is sold in.
 */
import { mealQuantity } from '../household';

/** @param {any} product */
export const stepOf = (product) => (Number(product?.increment) > 0 ? Number(product.increment) : 1);

const capOf = (product) => (Number(product?.dailyCap) > 0 ? Number(product.dailyCap) : 99);

/** Round to a buyable step, never below one step when anything was asked for, never over the cap. */
export function roundToStep(product, qty) {
  const step = stepOf(product);
  if (!(qty > 0)) return 0;
  const steps = Math.max(1, Math.round(qty / step + 1e-9));
  const q = Math.round(steps * step * 1000) / 1000;
  return Math.min(q, capOf(product));
}

/**
 * @param {any} product
 * @param {{ value: number, unit?: string|null }} amount  unit: KG | GRAM | BUNCH | PIECE | DOZEN | PACK
 * @returns {number} in the product's own unit, rounded; 0 when nothing sensible
 */
export function toProductQty(product, amount) {
  if (!amount || !(amount.value > 0)) return 0;
  const v = amount.value;
  const sold = product?.unit || 'PIECE';
  const said = amount.unit || null;
  let q;
  if (sold === 'KG') {
    if (said === 'GRAM') q = v / 1000;
    else if (said === 'KG') q = v;
    // "tomato 500" means grams; "tomato 2" means kilos.
    else q = v >= 50 ? v / 1000 : v;
  } else if (sold === 'DOZEN') {
    if (said === 'DOZEN') q = v;
    else if (said === 'PIECE') q = v / 12;
    // "6 bananas" is half a dozen; "2 bananas"… is more likely "2 dozen" said loosely.
    else q = v >= 6 ? v / 12 : v;
  } else if (said === 'DOZEN') {
    q = v * 12;
  } else if (said === 'GRAM') {
    // Grams of something sold by the piece or bunch: we cannot weigh it, so one.
    q = 1;
  } else {
    q = v;
  }
  return roundToStep(product, q);
}

/** What "add tomatoes" adds when no amount was said. */
export function defaultQty(product, household) {
  const forFamily = household ? mealQuantity(product, household) : null;
  if (forFamily) return forFamily;
  // Herbs and aromatics (ginger, garlic, chillies, coriander…): a little, whatever the family size.
  if ((product?.categoryId || product?.category) === 'cat_herb')
    return roundToStep(product, stepOf(product));
  if (product?.unit === 'KG') return roundToStep(product, 0.5);
  return roundToStep(product, stepOf(product));
}

/** "for 4 people": one meal for that many adults; for herbs (never judged per person) one step. */
export function peopleQty(product, people) {
  const n = Math.max(1, Math.min(30, Math.round(people)));
  return mealQuantity(product, { adults: n, children: 0 }) || roundToStep(product, stepOf(product));
}

/** "1 kg", "250 g", "2 bunches", "1 dozen" — for showing what was done. */
export function formatQty(product, qty) {
  const q = Number(qty) || 0;
  const unit = product?.unit;
  if (unit === 'KG') return q < 1 ? `${Math.round(q * 1000)} g` : `${+q.toFixed(2)} kg`;
  const n = +q.toFixed(2);
  if (unit === 'BUNCH') return `${n} bunch${n === 1 ? '' : 'es'}`;
  if (unit === 'DOZEN') return `${n} dozen`;
  if (unit === 'PACK') return `${n} pack${n === 1 ? '' : 's'}`;
  return `${n}`;
}
