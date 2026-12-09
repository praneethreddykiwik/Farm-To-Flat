/**
 * Basket-breaker report (App Build List item 37, Rapture7): baskets that were started but never became
 * an order, how long people take from the first item to ordering, and how many visits it takes.
 *
 * Built only from what the app already records: `cart_updated` (every basket change, with the item,
 * quantity and basket value after it), `checkout_started` (each visit to checkout) and placed orders.
 * Aggregates only: no names, numbers or flats, so the agency's view-only login can read it as is.
 *
 * A "basket" is one customer's basket activity on one IST day. It counts as ORDERED when that
 * customer placed an order within 24 hours of the day's first basket change; otherwise it is
 * ABANDONED, and its value is the basket value after the day's last change.
 */
import { listOps } from '../ops-store.js';
import { wasPlaced } from './customer-history.js';
import { addDaysISO, istInstantMs, todayISO } from './dates.js';
import { getProduct, listOrders } from '../store.js';
import { reportOrders } from './test-data.js';

const DAY = 864e5;
const HOUR = 36e5;
const istDay = (iso) => todayISO(Date.parse(iso));
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

/**
 * One event name in the range, oldest first. Two events in the same millisecond keep the order they
 * arrived in (listOps keeps it; Array.prototype.sort is stable), so a basket's last value is its last.
 */
function inArrivalOrder(name, fromMs, toMs) {
  return listOps('event')
    .filter((e) => e.name === name && e.customerId)
    .map((e) => ({ e, ms: Date.parse(e.at) }))
    .filter(({ ms }) => ms >= fromMs && ms <= toMs)
    .sort((a, b) => a.ms - b.ms)
    .map(({ e }) => e);
}

/**
 * @param {{ from: string, to: string }} range  IST dates, inclusive
 */
export function basketBreakers({ from, to }) {
  const fromMs = istInstantMs(from, '00:00');
  const toMs = istInstantMs(addDaysISO(to, 1), '00:00');
  // Orders may land up to a day after the basket was started.
  const carts = inArrivalOrder('cart_updated', fromMs, toMs);
  const checkouts = inArrivalOrder('checkout_started', fromMs, toMs + DAY);
  const orders = reportOrders()
    .filter(wasPlaced)
    .filter((o) => o.customerId)
    .map((o) => ({ customerId: o.customerId, at: Date.parse(o.createdAt) }))
    .filter((o) => o.at >= fromMs && o.at < toMs + DAY);

  /** @type {Map<string, { customerId: string, day: string, first: number, last: number, value: number, items: Map<string, number>, changes: number }>} */
  const baskets = new Map();
  for (const e of carts) {
    const at = Date.parse(e.at);
    const day = istDay(e.at);
    const key = `${e.customerId}|${day}`;
    let b = baskets.get(key);
    if (!b) {
      b = {
        customerId: e.customerId,
        day,
        first: at,
        last: at,
        value: 0,
        items: new Map(),
        changes: 0,
      };
      baskets.set(key, b);
    }
    b.last = at;
    b.changes += 1;
    b.value = Number(e.props?.cart_value) || 0;
    const pid = e.props?.product_id;
    if (typeof pid === 'string') {
      const q = Number(e.props?.quantity) || 0;
      if (q > 0) b.items.set(pid, q);
      else b.items.delete(pid);
    }
  }

  const ordersOf = new Map();
  for (const o of orders) {
    if (!ordersOf.has(o.customerId)) ordersOf.set(o.customerId, []);
    ordersOf.get(o.customerId).push(o.at);
  }
  const orderedWithin = (customerId, start, ms) =>
    (ordersOf.get(customerId) || []).find((t) => t >= start && t <= start + ms) ?? null;

  const list = [...baskets.values()];
  const minutesToOrder = [];
  const abandoned = [];
  for (const b of list) {
    const t = orderedWithin(b.customerId, b.first, DAY);
    if (t != null) minutesToOrder.push(Math.max(0, Math.round((t - b.first) / 60000)));
    else abandoned.push(b);
  }

  // Checkout reached but no order within 2 hours; and how many of those were under the minimum.
  let checkoutNoOrder = 0;
  let belowMinimum = 0;
  for (const c of checkouts) {
    const at = Date.parse(c.at);
    if (at >= toMs) continue;
    if (orderedWithin(c.customerId, at, 2 * HOUR) == null) {
      checkoutNoOrder += 1;
      if (c.props?.below_minimum === true) belowMinimum += 1;
    }
  }

  // Visits before ordering: for each customer whose first order in the range followed basket
  // activity, the number of distinct days with basket activity up to and including that day.
  const daysOf = new Map();
  for (const b of list) {
    if (!daysOf.has(b.customerId)) daysOf.set(b.customerId, []);
    daysOf.get(b.customerId).push(b.first);
  }
  const visits = [];
  for (const [cid, starts] of daysOf) {
    const firstOrder = (ordersOf.get(cid) || []).sort((a, b) => a - b)[0];
    if (firstOrder == null) continue;
    const n = starts.filter((s) => s <= firstOrder).length;
    if (n > 0) visits.push(n);
  }

  // What was left behind most often.
  const left = new Map();
  for (const b of abandoned)
    for (const pid of b.items.keys()) left.set(pid, (left.get(pid) || 0) + 1);
  const leftBehind = [...left.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([productId, baskets]) => ({
      productId,
      name: getProduct(productId)?.name || 'A product no longer listed',
      baskets,
    }));

  // By IST hour the abandoned baskets were last touched, so the reminder times can be checked.
  const byHour = Array.from({ length: 24 }, () => 0);
  for (const b of abandoned) byHour[new Date(b.last + 5.5 * HOUR).getUTCHours()] += 1;

  const abandonedValue = abandoned.reduce((s, b) => s + b.value, 0);
  return {
    started: list.length,
    ordered: list.length - abandoned.length,
    abandoned: abandoned.length,
    abandonedPct: pct(abandoned.length, list.length),
    abandonedValuePaise: String(abandonedValue),
    averageAbandonedPaise: String(
      abandoned.length ? Math.round(abandonedValue / abandoned.length) : 0,
    ),
    medianMinutesToOrder: median(minutesToOrder),
    checkoutNoOrder,
    checkoutBelowMinimum: belowMinimum,
    averageVisitsBeforeOrder: visits.length
      ? Math.round((visits.reduce((s, n) => s + n, 0) / visits.length) * 10) / 10
      : null,
    leftBehind,
    abandonedByHour: byHour,
  };
}
