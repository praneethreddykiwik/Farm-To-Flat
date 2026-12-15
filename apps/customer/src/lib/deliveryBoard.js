/**
 * The delivery round's day picker and search (app/staff/fulfilment.js), kept here so they can be
 * tested without the screen.
 */
import { dayNumber, dayShort, monthShort } from './dates';
import { t } from './i18n';

/** Today in India, YYYY-MM-DD. */
export const todayIST = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
/** "2026-12-12" -> "Sat 12 Dec" (in the reader's language when `lang` is given) */
export const shortDate = (iso, lang = 'en') => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? String(iso || '')
    : `${dayShort(iso, lang)} ${dayNumber(iso)} ${monthShort(iso, lang)}`;
};
/** "Today", "Tomorrow", "Sat 12 Dec", or "Thu 10 Dec · overdue" for an open day in the past. */
export const dayLabel = (iso, today, lang = 'en') => {
  const tm = new Date(`${today}T00:00:00Z`);
  tm.setUTCDate(tm.getUTCDate() + 1);
  if (iso === today) return t('staffToday', lang);
  if (iso === tm.toISOString().slice(0, 10)) return t('staffTomorrow', lang);
  return iso < today
    ? t('staffOverdue', lang, { day: shortDate(iso, lang) })
    : shortDate(iso, lang);
};

/**
 * Delivery days with work on them, soonest first (tracker 11 Dec, fulfilment review). The round used
 * to list every day at once, and every order ever delivered. A delivered order before today is
 * history and is left off; an open one from a past day is overdue and stays listed.
 */
export function deliveryDays(orders, today) {
  const m = new Map();
  for (const o of orders) {
    if (!o.deliveryDate) continue;
    if (o.status === 'DELIVERED' && o.deliveryDate < today) continue;
    const d = m.get(o.deliveryDate) || { date: o.deliveryDate, open: 0 };
    if (o.status !== 'DELIVERED') d.open += 1;
    m.set(o.deliveryDate, d);
  }
  if (!m.has(today)) m.set(today, { date: today, open: 0 });
  return [...m.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Tracker row 152: find an order by its number (all of it, or just the digits — "4372" finds
 * F2F-4372), the customer's name, the flat, or the phone number.
 */
export function matchesSearch(o, query) {
  const q = String(query || '')
    .trim()
    .toLowerCase();
  if (!q) return true;
  const hay = [
    o.orderNumber,
    o.customerName,
    o.mobile,
    o.address?.flat,
    o.address?.block && o.address?.flat ? `${o.address.block} ${o.address.flat}` : '',
    o.address?.block && o.address?.flat ? `${o.address.block}-${o.address.flat}` : '',
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return hay.includes(q);
}

/** The customer asked for the bag to be left at the door: the proof is a photo, not a code. */
export const wantsDoor = (o) => o?.handover === 'DOOR';

/**
 * The lines to pack. A line can be marked short once, only before the order leaves, and never a
 * coupon's free gift: the same rules the server applies (routes/admin/tracker.js).
 */
export function packLines(o) {
  const shorts = o?.shorts || [];
  const open = ['CONFIRMED', 'PACKING'].includes(o?.status);
  return (o?.items || []).map((i) => {
    const short = shorts.find((s) => s.productId === i.productId);
    return {
      key: i.id || i.productId,
      productId: i.productId,
      name: i.name,
      unit: i.unit,
      quantity: Number(i.quantity),
      replacedWith: short?.outcome === 'REPLACED' ? short.replacedWith : null,
      canShort: open && !i.free && !short,
    };
  });
}
