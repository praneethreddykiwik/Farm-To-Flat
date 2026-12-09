/**
 * Mock of /api/v1/nudges (Rapture7 rows 9, 10, 22) — the same shapes as apps/api/src/routes/nudges.js,
 * so the second-order banner, the reminder mute and the tomorrow's-basket sheet work with mocks on.
 * In memory; resets with the mock state.
 */
import { PRODUCTS } from './data';
import { addDaysISO, todayISO, weekdayOf } from '../../lib/dates';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const COUNTS = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
const OPEN = new Set(['PENDING_PAYMENT', 'CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY']);

const prefs = {
  remindersMuted: false,
  tomorrowBasketOff: false,
  offerPopupSeenAt: null,
  /** @type {number[]|null} */ days: null,
};
const prefsView = () => ({
  remindersMuted: prefs.remindersMuted,
  tomorrowBasketOff: prefs.tomorrowBasketOff,
  days: prefs.days,
  hasUsual: !!prefs.days?.length,
});

export function resetMockNudges() {
  prefs.remindersMuted = false;
  prefs.tomorrowBasketOff = false;
  prefs.offerPopupSeenAt = null;
}

const ok = (body) => ({ status: 200, body });
const bad = (message) => ({
  status: 422,
  body: { error: { code: 'VALIDATION', message } },
});

/** The second-order offer for the mock shopper: one delivered order, within 7 days of it. */
function offerFor(orders) {
  const placed = orders.filter((o) => COUNTS.has(o.status) || o.status === 'PENDING_PAYMENT');
  if (placed.length !== 1 || placed[0].status !== 'DELIVERED') return null;
  const at = Date.parse(placed[0].deliveredAt || placed[0].createdAt);
  const endsAt = at + 7 * 864e5;
  const msLeft = endsAt - Date.now();
  if (!(msLeft > 0)) return null;
  return {
    pct: 10,
    lowPct: 5,
    thresholdPaise: '40000',
    capPaise: '5000',
    withinDays: 7,
    endsAt: new Date(endsAt).toISOString(),
    daysLeft: Math.floor(msLeft / 864e5),
    hoursLeft: Math.floor((msLeft % 864e5) / 3600e3),
    showPopup: !prefs.offerPopupSeenAt,
    showBanner: true,
  };
}

function asBasket(order) {
  if (!order) return null;
  const items = [];
  let missing = 0;
  for (const line of order.items || []) {
    if (line.free) continue;
    const p = /** @type {any} */ (PRODUCTS.find((x) => x.id === line.productId));
    if (!p || (p.availability && p.availability !== 'AVAILABLE')) {
      missing += 1;
      continue;
    }
    const q = Number(line.quantity);
    items.push({
      productId: p.id,
      name: p.name,
      names: p.names,
      unit: p.unit,
      quantity: q.toFixed(3),
      image: p.image,
      unitPricePaise: String(p.pricePaise),
      lineTotalPaise: String(Math.round(Number(p.pricePaise) * q)),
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

/**
 * @param {string} method
 * @param {string} p  path without the query
 * @param {Record<string,string>} query
 * @param {any} body
 * @param {{ orders: any[] }} state
 */
export function handleNudges(method, p, query, body, state) {
  if (!p.startsWith('/nudges')) return null;
  if (method === 'GET' && p === '/nudges')
    return ok({
      offer: offerFor(state.orders),
      prefs: prefsView(),
      tomorrowBasket: { enabled: true, homeCard: true },
      serverTime: new Date().toISOString(),
    });
  if (method === 'POST' && p === '/nudges/offer-popup-seen') {
    prefs.offerPopupSeenAt = prefs.offerPopupSeenAt || new Date().toISOString();
    return ok({ ok: true });
  }
  if (method === 'PUT' && p === '/nudges/prefs') {
    const keys = Object.keys(body || {});
    if (
      keys.some((k) => !['remindersMuted', 'tomorrowBasketOff', 'days', 'daysSource'].includes(k))
    )
      return bad('Invalid request.');
    for (const k of keys) {
      if (k === 'daysSource') continue;
      if (k === 'days') {
        if (!Array.isArray(body.days) || body.days.some((d) => !(d >= 0 && d <= 6)))
          return bad('Invalid request.');
        prefs.days = [...new Set(body.days)].sort();
        continue;
      }
      if (typeof body[k] !== 'boolean') return bad('Invalid request.');
      prefs[k] = body[k];
    }
    return ok({
      prefs: prefsView(),
    });
  }
  if (method === 'GET' && p === '/nudges/tomorrow-basket') {
    if (query.date && !/^\d{4}-\d{2}-\d{2}$/.test(query.date)) return bad('Invalid query.');
    const today = todayISO();
    const forDate =
      query.date && query.date > today && query.date <= addDaysISO(today, 7)
        ? query.date
        : addDaysISO(today, 1);
    const wd = weekdayOf(forDate);
    const past = state.orders
      .filter((o) => COUNTS.has(o.status) && o.deliveryDate && o.deliveryDate < forDate)
      .sort((a, b) => (a.deliveryDate < b.deliveryDate ? 1 : -1));
    const sameDay = past.find((o) => weekdayOf(o.deliveryDate) === wd) || null;
    const last = past[0] || null;
    return ok({
      enabled: true,
      off: prefs.tomorrowBasketOff,
      forDate,
      weekday: wd,
      weekdayName: WEEKDAYS[wd],
      alreadyOrdered: state.orders.some((o) => o.deliveryDate === forDate && OPEN.has(o.status)),
      sameWeekday: asBasket(sameDay),
      lastOrder: last && sameDay && last.id === sameDay.id ? null : asBasket(last),
    });
  }
  return null;
}
