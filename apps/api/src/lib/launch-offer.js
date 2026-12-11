/**
 * Launch offer rules (Rapture7 brief 19 Nov 2026; approved — Build List rows 10 and 17). They ship
 * SWITCHED OFF and every number is editable in the admin (Friday report → Settings → Launch offer):
 * the owner switches the offer on there.
 *
 *   First order:   5% off, plus (optional, off by default) a free product at ₹0 — "free greens".
 *   Second order:  placed within 7 days of the FIRST DELIVERY → 10% off a basket of ₹400 or more
 *                  (capped at ₹50), 5% off below ₹400.
 *   Window:        six weeks from each community's own launch date (set per community in the
 *                  admin); a community with no date uses the global dates (IST, inclusive).
 *
 * The server is the only authority: the app shows what `secondOfferStatus` returns and the bill
 * carries what `launchOfferFor` returns — it never works out a discount itself.
 *
 * One discount per order: a coupon the customer applied wins and the offer stands aside, so a
 * basket is never discounted twice. The discount travels in the order's existing discount field
 * (the bill, the invoice and every refund already handle it); its TYPE is recorded alongside so the
 * Friday report can split discount cost by type.
 */
import { getProduct, listOrdersForCustomer } from '../store.js';
import { getSettings } from '../ops-store.js';
import { gateAllows } from './category-gates.js';
import { addDaysISO, todayISO } from './dates.js';

const PLACED = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
// Security pentest 21 Nov 2026 (C10): counting only CONFIRMED-or-later let a customer open several
// prepaid checkouts in a row — each one still PENDING_PAYMENT, so each one looked like the "first"
// and took the first-order discount — then pay them all. An order awaiting payment already holds
// the offer, so it counts. Orders that will never be paid (PAYMENT_FAILED — which is also what an
// expired checkout becomes — and CANCELLED) do not count, so a failed first payment never burns
// the offer: the customer's next real first order still gets it.
const HOLDS_OFFER = new Set([...PLACED, 'PENDING_PAYMENT']);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The offer's dates for one community: six weeks (`windowWeeks`) from its own launch date when one
 * is set, otherwise the global start and end.
 * @param {any} s  the launchOffer settings
 * @param {string|null|undefined} communityId
 * @returns {{ startDate: string, endDate: string, perCommunity: boolean }}
 */
export function offerWindow(s, communityId) {
  const own = communityId ? s.communityStartDates?.[communityId] : null;
  if (own && DATE_RE.test(own)) {
    const weeks = Number(s.windowWeeks) > 0 ? Number(s.windowWeeks) : 6;
    return { startDate: own, endDate: addDaysISO(own, weeks * 7 - 1), perCommunity: true };
  }
  return { startDate: s.startDate, endDate: s.endDate, perCommunity: false };
}

function inWindow(s, communityId, now) {
  const today = todayISO(now);
  const w = offerWindow(s, communityId);
  return today >= w.startDate && today <= w.endDate;
}

/** The community a customer's offer is judged by when the caller does not say: their first order's. */
function communityOf(placed, communityId) {
  if (communityId) return communityId;
  const first = [...placed].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0];
  return first?.address?.communityId || null;
}

const placedOrders = (customerId) =>
  listOrdersForCustomer(customerId).filter((o) => HOLDS_OFFER.has(o.status));

/**
 * The offer this customer would get on a basket of `subtotalPaise` right now, or null.
 * @param {string} customerId
 * @param {number} subtotalPaise
 * @param {number} [now]
 * @param {{ communityId?: string|null }} [opts]  the delivery address's community
 * @returns {{ type: 'LAUNCH_FIRST'|'LAUNCH_SECOND', label: string, pct: number, discountPaise: number } | null}
 */
export function launchOfferFor(customerId, subtotalPaise, now = Date.now(), opts = {}) {
  const s = getSettings('launchOffer');
  if (!s.enabled || !customerId || !(subtotalPaise > 0)) return null;
  const placed = placedOrders(customerId);
  if (!inWindow(s, communityOf(placed, opts.communityId), now)) return null;

  if (placed.length === 0) {
    const pct = Number(s.firstOrderPct) || 0;
    if (pct <= 0) return null;
    return {
      type: 'LAUNCH_FIRST',
      label: `Launch offer · ${pct}% off your first order`,
      pct,
      discountPaise: Math.round((subtotalPaise * pct) / 100),
    };
  }
  const second = secondOrderTerms(s, placed, now);
  if (!second) return null;
  const big = subtotalPaise >= Number(s.secondOrderThresholdPaise);
  const pct = Number(big ? s.secondOrderPct : s.secondOrderLowPct) || 0;
  if (pct <= 0) return null;
  let d = Math.round((subtotalPaise * pct) / 100);
  if (big && Number(s.secondOrderCapPaise) > 0) d = Math.min(d, Number(s.secondOrderCapPaise));
  return {
    type: 'LAUNCH_SECOND',
    label: `Launch offer · ${pct}% off your second order`,
    pct,
    discountPaise: d,
  };
}

/** The one delivered first order and when its 7 days end, or null. */
function secondOrderTerms(s, placed, now) {
  if (placed.length !== 1) return null;
  const first = placed[0];
  if (first.status !== 'DELIVERED' || !first.deliveredAt) return null;
  const delivered = Date.parse(first.deliveredAt);
  if (!Number.isFinite(delivered)) return null;
  const endsAt = delivered + Number(s.secondOrderWithinDays) * 864e5;
  if (now > endsAt) return null;
  return { first, deliveredAt: delivered, endsAt };
}

/**
 * The second-order offer as the app shows it (home banner, pop-up, reminders), or null when the
 * customer has none right now: offer off, outside the dates, not exactly one delivered order, past
 * the days, or already used (a second order placed).
 * @param {string} customerId
 * @param {number} [now]
 */
export function secondOfferStatus(customerId, now = Date.now()) {
  const s = getSettings('launchOffer');
  if (!s.enabled || !customerId) return null;
  const placed = placedOrders(customerId);
  const terms = secondOrderTerms(s, placed, now);
  if (!terms) return null;
  if (!inWindow(s, communityOf(placed, null), now)) return null;
  const pct = Number(s.secondOrderPct) || 0;
  const lowPct = Number(s.secondOrderLowPct) || 0;
  if (pct <= 0 && lowPct <= 0) return null;
  const msLeft = Math.max(0, terms.endsAt - now);
  return {
    pct,
    lowPct,
    thresholdPaise: Number(s.secondOrderThresholdPaise) || 0,
    capPaise: Number(s.secondOrderCapPaise) || 0,
    withinDays: Number(s.secondOrderWithinDays),
    firstOrderId: terms.first.id,
    deliveredAt: new Date(terms.deliveredAt).toISOString(),
    endsAt: new Date(terms.endsAt).toISOString(),
    msLeft,
    daysLeft: Math.floor(msLeft / 864e5),
    hoursLeft: Math.floor((msLeft % 864e5) / 3600e3),
    popupEnabled: s.popupEnabled !== false,
    bannerEnabled: s.bannerEnabled !== false,
  };
}

/**
 * One plain sentence about the second-order offer, for pushes and reminders. Numbers come from the
 * settings, so a change in the admin changes the wording too. Never "undefined" or "NaN".
 * @param {NonNullable<ReturnType<typeof secondOfferStatus>>} st
 */
export function secondOfferSentence(st) {
  const r = (p) => `₹${Math.round(p / 100).toLocaleString('en-IN')}`;
  // Rounded up for a sentence: right after the delivery it reads "7 days left", not "6".
  const days = Math.ceil(st.msLeft / 864e5);
  const left =
    st.msLeft >= 864e5
      ? `${days} day${days === 1 ? '' : 's'} left`
      : `${Math.max(1, Math.ceil(st.msLeft / 3600e3))} h left`;
  const main =
    st.thresholdPaise > 0
      ? `${st.pct}% off your second order of ${r(st.thresholdPaise)} or more${st.capPaise > 0 ? ` (up to ${r(st.capPaise)})` : ''}`
      : `${st.pct}% off your second order${st.capPaise > 0 ? ` (up to ${r(st.capPaise)})` : ''}`;
  const low = st.thresholdPaise > 0 && st.lowPct > 0 ? `, ${st.lowPct}% below that` : '';
  return `${main}${low} — ${left}.`;
}

/**
 * The first order's free item ("free greens", Build List row 17), or null: offer on, free item on,
 * a product chosen, inside the dates, no order placed yet, and the product sellable right now.
 * @param {string} customerId
 * @param {number} [now]
 * @param {{ communityId?: string|null }} [opts]
 * @returns {{ productId: string, quantity: number, name: string } | null}
 */
export function firstOrderFreeItem(customerId, now = Date.now(), opts = {}) {
  const s = getSettings('launchOffer');
  if (!s.enabled || !s.freeItemEnabled || !s.freeItemProductId || !customerId) return null;
  const placed = placedOrders(customerId);
  if (placed.length !== 0) return null;
  if (!inWindow(s, communityOf(placed, opts.communityId), now)) return null;
  const p = getProduct(s.freeItemProductId);
  if (
    !p ||
    p.isActive === false ||
    (p.availability && p.availability !== 'AVAILABLE') ||
    !gateAllows(p)
  )
    return null;
  const quantity = Number(s.freeItemQuantity) > 0 ? Number(s.freeItemQuantity) : 1;
  return { productId: p.id, quantity, name: p.name };
}
