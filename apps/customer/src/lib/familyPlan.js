/**
 * Meal planner: "Just me" or "My family" (Rapture7 Build List row 8, 9 Dec 2026).
 *
 * The rule (the server's, apps/api/src/lib/planner-household.js — keep the two in step):
 *   - every meal in a plan is written for ONE adult portion, so the calories and protein shown stay
 *     per person;
 *   - the shopping list multiplies those grams by the portion factor
 *         adults + children × childPortion        (childPortion 0.6 unless the admin changed it)
 *     e.g. 2 adults + 2 children → 3.2 adult portions;
 *   - each product is then rounded UP to what can actually be bought (its sale unit and step), and
 *     held to its per-order limit;
 *   - "missing" is what the plan needs that the basket does not already hold.
 *
 * Pure: no React, no store. The screen supplies the products, the plan and the basket.
 */
import { orderQuantityFor } from './nutrition';
import { t } from './i18n';

export const CHILD_PORTION_DEFAULT = 0.6;
export const MAX_ADULTS = 12;
export const MAX_CHILDREN = 12;

/** A planner household made safe. Anything unknown is "Just me". */
export function cleanPlannerHousehold(h) {
  if (!h || h.mode !== 'family') return { mode: 'personal' };
  const adults = Math.min(MAX_ADULTS, Math.max(1, Math.round(Number(h.adults) || 1)));
  const children = Math.min(MAX_CHILDREN, Math.max(0, Math.round(Number(h.children) || 0)));
  return { mode: 'family', adults, children };
}

const shareOf = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(1, Math.max(0.3, n)) : CHILD_PORTION_DEFAULT;
};

/** How many adult portions to shop for. "Just me" is 1. Two decimals. */
export function portionFactor(h, childPortion) {
  const c = cleanPlannerHousehold(h);
  if (c.mode !== 'family') return 1;
  const share = shareOf(childPortion ?? h?.childPortion);
  return Math.round((c.adults + c.children * share) * 100) / 100;
}

/** The household as the plan keeps it: mode, counts, the child share and the factor. */
export function planHousehold(h, childPortion) {
  const c = cleanPlannerHousehold(h);
  const share = shareOf(childPortion ?? h?.childPortion);
  return { ...c, childPortion: share, portionFactor: portionFactor(c, share) };
}

const round3 = (n) => Math.round(n * 1000) / 1000;

/** Up to the next whole step of the product (a hair under a step is that step). */
export function roundUpToStep(qty, product) {
  const step = Number(product?.increment) > 0 ? Number(product.increment) : 1;
  if (!(qty > 0)) return 0;
  return round3(Math.max(1, Math.ceil(qty / step - 1e-6)) * step);
}

/** Down to a whole step, for the per-order limit (never above what may be ordered). */
function floorToStep(qty, product) {
  const step = Number(product?.increment) > 0 ? Number(product.increment) : 1;
  return round3(Math.floor(qty / step + 1e-6) * step);
}

/**
 * The plan's shopping list sized for who is eating, set against the basket.
 *
 * @param {{productId:string, grams:number}[]} shopping   per ONE adult portion (the plan's grams)
 * @param {Record<string, any>} productsById
 * @param {{ portionFactor?: number, cartItems?: {productId:string, quantity:string|number}[] }} [opts]
 * @returns {{ p:any, grams:number, familyGrams:number, qty:number, have:number, missingQty:number, addTo:number, paise:number, capped:boolean }[]}
 */
export function planShoppingLines(shopping, productsById, opts = {}) {
  const factor = Number(opts.portionFactor) > 0 ? Number(opts.portionFactor) : 1;
  const inBasket = {};
  for (const it of opts.cartItems || [])
    inBasket[it.productId] = (inBasket[it.productId] || 0) + (Number(it.quantity) || 0);
  return (shopping || [])
    .map((s) => {
      const p = productsById?.[s.productId];
      if (!p) return null;
      const grams = Math.max(0, Math.round(Number(s.grams) || 0));
      const familyGrams = Math.round(grams * factor);
      let qty = orderQuantityFor(p, s.productId, familyGrams);
      let capped = false;
      const cap = Number(p.dailyCap);
      if (cap > 0 && qty > cap) {
        qty = floorToStep(cap, p);
        capped = true;
      }
      const have = round3(inBasket[s.productId] || 0);
      const missingQty = qty - have > 1e-6 ? roundUpToStep(qty - have, p) : 0;
      let addTo = round3(have + missingQty);
      if (cap > 0 && addTo > cap) addTo = Math.max(have, floorToStep(cap, p));
      return {
        p,
        grams,
        familyGrams,
        qty,
        have,
        missingQty: round3(addTo - have),
        addTo,
        paise: Math.round(Number(p.pricePaise) * qty) || 0,
        capped,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.paise - a.paise);
}

/** What the plan needs that the basket does not hold yet. */
export const missingItems = (lines) => (lines || []).filter((l) => l.missingQty > 0);

/** "2 adults, 1 child" in the reading language. Empty for "Just me". */
export function familyLabel(h, lang) {
  const c = cleanPlannerHousehold(h);
  if (c.mode !== 'family') return '';
  const a = c.adults === 1 ? t('fpAdults1', lang) : t('fpAdultsN', lang, { n: c.adults });
  if (!c.children) return a;
  const k = c.children === 1 ? t('fpChildren1', lang) : t('fpChildrenN', lang, { n: c.children });
  return `${a}, ${k}`;
}
