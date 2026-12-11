/**
 * The delivery round's day picker and search (app/staff/fulfilment.js), kept here so they can be
 * tested without the screen.
 */
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Today in India, YYYY-MM-DD. */
export const todayIST = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
/** "2026-12-12" -> "Sat 12 Dec" */
export const shortDate = (iso) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? String(iso || '')
    : `${WD[d.getUTCDay()]} ${d.getUTCDate()} ${MO[d.getUTCMonth()]}`;
};
export const dayLabel = (iso, today) => {
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  if (iso === today) return 'Today';
  if (iso === t.toISOString().slice(0, 10)) return 'Tomorrow';
  return iso < today ? `${shortDate(iso)} · overdue` : shortDate(iso);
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
