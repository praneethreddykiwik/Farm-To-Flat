/**
 * On time = delivered by the end of the community's delivery window — Rapture7 App Build List
 * row 5 ("store the time the door code is entered and whether it was by 11 AM").
 *
 * The rule: the door-code time is at or before the window's END on the delivery day (11:00 for a
 * 07:00–11:00 window). Early counts as on time — a bag at the door at 6:50 kept the promise. This
 * used to be worked out three different ways (the event counted "before the window opened" as
 * late, the Friday report the same, the Promise tab did not), and only ever computed, never
 * stored. Now it is computed ONCE, when the order is delivered, and stored (OpsRecord kind
 * `deliveryTiming`, id = order id). Everything that reports on-time reads the stored answer; an
 * order delivered before this existed falls back to the same rule computed from `deliveredAt`.
 *
 * Unknown window or date → null, never a guess.
 */
import { getCommunity } from '../store.js';
import { getOps, putOpsSoft } from '../ops-store.js';
import { communityWindows } from './windows.js';
import { istInstantMs } from './dates.js';

/** The instant this order's window ends, or null when it cannot be known. */
export function windowEndOf(o) {
  try {
    const c = getCommunity(o?.address?.communityId);
    const def = c ? communityWindows(c).find((w) => w.key === o.window) : null;
    if (!def || !o.deliveryDate) return null;
    return { endMs: istInstantMs(o.deliveryDate, def.end), end: def.end };
  } catch {
    return null;
  }
}

/** The rule itself, from the order's own fields. true / false / null (cannot tell). */
export function computeOnTime(o) {
  if (!o?.deliveredAt) return null;
  const w = windowEndOf(o);
  if (!w) return null;
  const at = Date.parse(o.deliveredAt);
  if (!Number.isFinite(at)) return null;
  return at <= w.endMs;
}

/**
 * Store when and whether an order was on time. Called once, as the order becomes DELIVERED. Soft:
 * a reporting record must never be the reason a delivery fails. A second call keeps the first answer.
 */
export function recordDeliveryTiming(o) {
  if (!o?.id || o.status !== 'DELIVERED') return null;
  const had = getOps('deliveryTiming', o.id);
  if (had) return had;
  const w = windowEndOf(o);
  return putOpsSoft('deliveryTiming', o.id, {
    orderId: o.id,
    deliveredAt: o.deliveredAt || new Date().toISOString(),
    windowEnd: w?.end || null,
    deliveryDate: o.deliveryDate || null,
    onTime: computeOnTime(o),
  });
}

/** The single answer every report uses: the stored one, else the same rule on the order's fields. */
export function onTimeOf(o) {
  if (!o || o.status !== 'DELIVERED') return null;
  const rec = getOps('deliveryTiming', o.id);
  if (rec && typeof rec.onTime === 'boolean') return rec.onTime;
  return computeOnTime(o);
}
