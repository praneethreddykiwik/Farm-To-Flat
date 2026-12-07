/**
 * What the basket's coupon is actually doing.
 *
 * Pure on purpose — no React Native — so the basket, the checkout and the floating basket bar read
 * the cart the same way, and the reading is unit-tested.
 *
 * The server keeps a code on the basket even when checkout would refuse it (the basket fell under
 * its minimum, it expired, its free gift sold out) so the customer can see it and take it off — but
 * then it takes nothing off the bill and comes with the reason: `cart.couponError`, repeated on
 * `cart.coupon.error` (apps/api customer-store.js `priceCart`). The app read neither, so a refused
 * code still showed as "applied 🎉" beside a ₹0 discount with no explanation. A FREE_ITEM code also
 * takes nothing off: its gift arrives as `cart.freeItem`, which was never shown either.
 *
 * @param {any} cart
 * @returns {{ coupon: any, applied: boolean, error: string|null, freeItem: any,
 *   discountPaise: number }}
 */
export function couponState(cart) {
  const coupon = cart?.coupon || null;
  const raw = coupon ? cart?.couponError || coupon.error || null : null;
  // A refusal with no words is still a refusal: `error` is '' rather than null so `applied` and the
  // screens agree, and the screen supplies its own fallback sentence.
  const error = raw ? String(raw.message || '') : null;
  const applied = !!coupon && raw == null;
  const freeItem = applied && cart?.freeItem?.name ? cart.freeItem : null;
  const n = Number(coupon?.discountPaise ?? cart?.couponDiscountPaise);
  return {
    coupon,
    applied,
    error,
    freeItem,
    discountPaise: applied && Number.isFinite(n) ? n : 0,
  };
}

/** The coupon to celebrate in a "… applied" line: only one that is really taking effect. */
export const appliedCoupon = (cart) => (couponState(cart).applied ? cart.coupon : null);
