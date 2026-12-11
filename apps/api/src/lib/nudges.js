/**
 * Small customer nudges (Rapture7 Build List rows 9 and 10, 9 Dec 2026), on the server so a phone
 * cannot invent them:
 *
 *   nudge state      one OpsRecord row per customer (kind 'nudgeState'): "mute cut-off reminders",
 *                    "don't show tomorrow's basket again", and the one-time second-order pop-up.
 *                    Holds no name, number or flat.
 *   tomorrow basket  "Your days" in the owner's simpler version: for the morning the customer is
 *                    shopping for, the list from the last order for the SAME weekday and the list
 *                    from their last order (any day), each cut to what is on sale now at today's
 *                    prices. It suggests; it never orders or charges anything — the app puts the
 *                    items in the basket, where they can be changed before checkout.
 *   measures         D3 (tomorrow's-basket prompts that became orders ÷ prompts shown) and
 *                    D4 (households that used the second-order offer ÷ households shown it).
 */
import { getProduct, listOrders, listOrdersForCustomer } from '../store.js';
import { defaultAddress } from '../customer-store.js';
import { getOps, getSettings, listOps, putOpsSoft } from '../ops-store.js';
import { gateAllows } from './category-gates.js';
import { addDaysISO, todayISO, weekdayOf } from './dates.js';
import { listEvents, track } from './events.js';
import { secondOfferSentence, secondOfferStatus } from './launch-offer.js';
import { productName } from './i18n.js';
import { proxyImageUrl } from './public-image.js';
import { reportOrders } from './test-data.js';
import { foundingHouseholds } from './founding.js';

// ── nudge state ──────────────────────────────────────────────────────────────

export const NUDGE_DEFAULTS = Object.freeze({
  remindersMuted: false,
  tomorrowBasketOff: false,
  offerPopupSeenAt: null,
  // WP-8: "Which mornings do you want your vegetables?" — weekdays 0 (Sunday) to 6, or null when
  // never answered ([] = answered "none"). `usual` is the list saved from the last order then.
  days: null,
  usual: null,
});

const cleanDays = (d) =>
  Array.isArray(d)
    ? [...new Set(d.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort()
    : null;

/**
 * @returns {{ remindersMuted: boolean, tomorrowBasketOff: boolean, offerPopupSeenAt: string|null,
 *   days: number[]|null, usual: any[]|null, daysSetAt: string|null }}
 */
export function nudgeStateOf(customerId) {
  const saved = (customerId && getOps('nudgeState', customerId)) || {};
  return {
    remindersMuted: saved.remindersMuted === true,
    tomorrowBasketOff: saved.tomorrowBasketOff === true,
    offerPopupSeenAt: saved.offerPopupSeenAt || null,
    days: cleanDays(saved.days),
    usual: Array.isArray(saved.usual) && saved.usual.length ? saved.usual : null,
    daysSetAt: saved.daysSetAt || null,
  };
}

/**
 * WP-8: save the mornings a household wants, and — when there are any — its usual basket: the
 * items of its most recent order (not gifts), which the evening prompt then offers first.
 * Event `ordering_days_set`.
 * @param {string} customerId
 * @param {number[]} days
 * @param {{ source?: string }} [opts]
 */
export function setOrderingDays(customerId, days, { source = 'settings' } = {}) {
  const clean = cleanDays(days) || [];
  const last = listOrdersForCustomer(customerId)
    .filter((o) => COUNTS.has(o.status))
    .sort(newestFirst)[0];
  const usual = clean.length
    ? (last?.items || [])
        .filter((l) => !l.free && Number(l.quantity) > 0)
        .map((l) => ({ productId: l.productId, quantity: String(l.quantity) }))
    : null;
  const st = setNudgeState(customerId, {
    days: clean,
    usual: usual && usual.length ? usual : null,
    daysSetAt: new Date().toISOString(),
  });
  track(
    'ordering_days_set',
    { days: clean, count: clean.length, source, has_usual: !!st.usual },
    { customerId },
  );
  return st;
}

/** Soft write: a reporting/preference row must never be why a screen fails. */
export function setNudgeState(customerId, patch) {
  const next = { ...nudgeStateOf(customerId), ...patch, updatedAt: new Date().toISOString() };
  putOpsSoft('nudgeState', customerId, next);
  return nudgeStateOf(customerId);
}

/**
 * The "Delivered" push for a FIRST order, with the second-order offer added (row 10) — one push,
 * not a second buzz a moment later. Only when the offer is on, its delivered line is switched on in
 * the admin, and the customer has not muted reminders in Profile.
 * @param {any} order  the order just delivered
 * @param {{ title: string, body: string }} copy  the usual Delivered wording
 */
export function deliveredCopyWithOffer(order, copy) {
  try {
    if (!order?.customerId || getSettings('launchOffer').deliveredPushEnabled === false)
      return copy;
    if (nudgeStateOf(order.customerId).remindersMuted) return copy;
    const st = secondOfferStatus(order.customerId);
    if (!st || st.firstOrderId !== order.id) return copy;
    track(
      'offer_reminder_shown',
      { surface: 'delivered_push', days_left: st.daysLeft },
      { customerId: order.customerId },
    );
    return { ...copy, body: `${copy.body} Next: ${secondOfferSentence(st)}` };
  } catch {
    return copy;
  }
}

// ── tomorrow's basket ────────────────────────────────────────────────────────

// Orders that really happened (or are about to): placed and paid, or delivered.
const COUNTS = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
const OPEN = new Set(['PENDING_PAYMENT', 'CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY']);
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const sellable = (p) =>
  !!p &&
  p.isActive !== false &&
  (!p.availability || p.availability === 'AVAILABLE') &&
  gateAllows(p);

/** One past order as a basket at today's prices, or null when nothing in it is on sale now. */
function asBasket(order) {
  if (!order) return null;
  const items = [];
  let missing = 0;
  for (const line of order.items || []) {
    if (line.free) continue; // a gift was never part of the list
    const p = getProduct(line.productId);
    const qty = Number(line.quantity);
    if (!sellable(p) || !(qty > 0)) {
      missing += 1;
      continue;
    }
    // Never more than the farm's day cap; still in the product's own steps.
    const inc = Number(p.increment) > 0 ? Number(p.increment) : 1;
    const capped = Math.min(qty, Number(p.dailyCap) > 0 ? Number(p.dailyCap) : qty);
    const q = Math.max(inc, Math.floor(capped / inc + 1e-9) * inc);
    items.push({
      productId: p.id,
      name: p.name,
      names: {
        hi: productName(p, 'hi') === p.name ? undefined : productName(p, 'hi'),
        te: productName(p, 'te') === p.name ? undefined : productName(p, 'te'),
      },
      unit: p.unit,
      quantity: q.toFixed(3),
      image: proxyImageUrl(p.image),
      unitPricePaise: String(p.pricePaise),
      lineTotalPaise: String(Math.round(p.pricePaise * q)),
    });
  }
  if (!items.length) return null;
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    deliveryDate: order.deliveryDate,
    weekday: weekdayOf(order.deliveryDate),
    items,
    totalPaise: String(items.reduce((n, i) => n + Number(i.lineTotalPaise), 0)),
    unavailableCount: missing,
  };
}

const newestFirst = (a, b) =>
  a.deliveryDate === b.deliveryDate
    ? a.createdAt < b.createdAt
      ? 1
      : -1
    : a.deliveryDate < b.deliveryDate
      ? 1
      : -1;

/**
 * What to suggest for the morning of `forDate`.
 * @param {string} customerId
 * @param {string} forDate  YYYY-MM-DD
 */
export function suggestedBaskets(customerId, forDate) {
  const mine = listOrdersForCustomer(customerId);
  const alreadyOrdered = mine.some((o) => o.deliveryDate === forDate && OPEN.has(o.status));
  const past = mine
    .filter((o) => COUNTS.has(o.status) && o.deliveryDate && o.deliveryDate < forDate)
    .sort(newestFirst);
  const wd = weekdayOf(forDate);
  const sameDay = past.find((o) => weekdayOf(o.deliveryDate) === wd) || null;
  const last = past[0] || null;
  const sameWeekday = asBasket(sameDay);
  // The same order twice would be two buttons that do one thing.
  const lastOrder = last && sameDay && last.id === sameDay.id ? null : asBasket(last);
  // WP-8: the usual basket, at today's prices, offered first on a morning the household chose.
  const st = nudgeStateOf(customerId);
  const usualB = st.usual
    ? asBasket({ id: null, orderNumber: null, deliveryDate: forDate, items: st.usual })
    : null;
  return {
    forDate,
    weekday: wd,
    weekdayName: WEEKDAYS[wd],
    alreadyOrdered,
    days: st.days,
    chosenDay: !!st.days?.includes(wd),
    usual: usualB ? { ...usualB, orderId: null, orderNumber: null } : null,
    sameWeekday,
    lastOrder,
  };
}

/** The morning a customer is shopping for right now: tomorrow (IST). */
export const shoppingForDate = (now = Date.now()) => addDaysISO(todayISO(now), 1);

// ── D3 and D4 ────────────────────────────────────────────────────────────────

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const inRange = (iso, from, to) => {
  const d = todayISO(Date.parse(iso));
  return d >= from && d <= to;
};

/**
 * D3 — tomorrow's-basket prompts that became orders ÷ prompts shown. A prompt is one household on
 * one evening (in-app sheet or push, counted once); it "became an order" when that household placed
 * an order for that morning after the prompt.
 * @param {{ from: string, to: string }} range  IST dates, inclusive
 */
export function tomorrowBasketConversion({ from, to }) {
  const prompts = new Map(); // `${cid}|${day}` → earliest prompt instant
  for (const e of listEvents({ name: 'tomorrow_basket_prompt_sent' })) {
    if (!e.customerId || !inRange(e.at, from, to)) continue;
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(e.props?.day)) ? e.props.day : null;
    const k = `${e.customerId}|${day || addDaysISO(todayISO(Date.parse(e.at)), 1)}`;
    const t = Date.parse(e.at);
    if (!prompts.has(k) || t < prompts.get(k)) prompts.set(k, t);
  }
  const orders = reportOrders().filter((o) => COUNTS.has(o.status) || o.status === 'CANCELLED');
  let converted = 0;
  const byChoice = {};
  // WP-8/9: the same share by community, tower and reminder design.
  const cuts = { byCommunity: {}, byTower: {}, byDesign: {}, byCohort: {} };
  const founding = foundingHouseholds();
  const bump = (table, key, hit) => {
    const t = (table[key] = table[key] || { prompts: 0, converted: 0 });
    t.prompts += 1;
    if (hit) t.converted += 1;
  };
  for (const [k, at] of prompts) {
    const [cid, day] = k.split('|');
    const addr = defaultAddress(cid);
    const design = getOps('reminderDesign', cid)?.design === 'B' ? 'B' : 'A';
    const hit = orders.some(
      (o) =>
        o.customerId === cid &&
        o.deliveryDate === day &&
        Date.parse(o.createdAt) >= at &&
        (o.status !== 'CANCELLED' || (o.timeline || []).some((t) => COUNTS.has(t.status))),
    );
    bump(cuts.byCommunity, addr?.communityId || 'unknown', hit);
    bump(cuts.byTower, `${addr?.communityId || 'unknown'}|${addr?.block || '?'}`, hit);
    bump(cuts.byDesign, design, hit);
    bump(cuts.byCohort, founding.has(cid) ? 'founding' : 'later', hit);
    if (
      orders.some(
        (o) =>
          o.customerId === cid &&
          o.deliveryDate === day &&
          Date.parse(o.createdAt) >= at &&
          (o.status !== 'CANCELLED' || (o.timeline || []).some((t) => COUNTS.has(t.status))),
      )
    )
      converted += 1;
  }
  for (const e of listEvents({ name: 'tomorrow_basket_action' })) {
    if (!inRange(e.at, from, to)) continue;
    const c = String(e.props?.choice || e.props?.action || 'unknown');
    byChoice[c] = (byChoice[c] || 0) + 1;
  }
  const withPct = (table) =>
    Object.fromEntries(
      Object.entries(table).map(([k, t]) => [k, { ...t, pct: pct(t.converted, t.prompts) }]),
    );
  return {
    prompts: prompts.size,
    converted,
    pct: pct(converted, prompts.size),
    byChoice,
    byCommunity: withPct(cuts.byCommunity),
    byTower: withPct(cuts.byTower),
    byDesign: withPct(cuts.byDesign),
    byCohort: withPct(cuts.byCohort),
  };
}

/**
 * D4 — households that used the second-order offer ÷ households shown it (home banner, pop-up or a
 * reminder carrying it). "Used" is an order with discount type LAUNCH_SECOND, from the order's own
 * record, placed by a household that had been shown the offer in the range.
 * @param {{ from: string, to: string }} range
 */
export function secondOfferConversion({ from, to }) {
  const shown = new Map(); // cid → first shown instant
  for (const e of listEvents({ name: 'offer_reminder_shown' })) {
    if (!e.customerId || !inRange(e.at, from, to)) continue;
    const t = Date.parse(e.at);
    if (!shown.has(e.customerId) || t < shown.get(e.customerId)) shown.set(e.customerId, t);
  }
  const usedBy = new Set(
    listOps('orderAttr')
      .filter((a) => a.discountType === 'LAUNCH_SECOND' && a.customerId && shown.has(a.customerId))
      .filter((a) => {
        const o = listOrdersForCustomer(a.customerId).find((x) => x.id === a.orderId);
        return o && COUNTS.has(o.status);
      })
      .map((a) => a.customerId),
  );
  return { shown: shown.size, used: usedBy.size, pct: pct(usedBy.size, shown.size) };
}
