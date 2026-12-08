/**
 * Reusable bags — Rapture7 App Build List row 4 ("maintain a bag count; a separate admin section
 * and a feature for delivery partners in the app").
 *
 * Orders go out in a branded reusable bag. Three numbers per order, stored as OpsRecord kind
 * `bagCount` (id = order id):
 *   packed    how many bags the packer put the order in (optional)
 *   out       how many the driver handed over at the door
 *   returned  how many empty bags the household gave back at that door
 * plus who recorded each and when. A household's balance — bags still with them — is
 *   Σ out (delivered orders) − Σ returned + Σ corrections
 * where a correction (kind `bagAdjust`) is an admin setting the count right, with a note.
 *
 * Nothing here ever blocks a delivery: the counts are optional, and a delivery whose count could
 * not be saved is still delivered.
 */
import { randomBytes } from 'node:crypto';
import { getOps, getSettings, listOps, putOps, putOpsSoft } from '../ops-store.js';
import { getCustomer } from '../customer-store.js';
import { listOrders } from '../store.js';
import { customerKeyOf } from './customer-history.js';

/** The most bags one order (or one door) can be counted with — a typo guard, not a business rule. */
export const BAG_MAX = 20;

const count = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, BAG_MAX) : null;
};

/** The switch and the stepper's starting number. */
export function bagSettings() {
  const s = getSettings('bags');
  const d = count(s.defaultPerOrder);
  return { enabled: s.enabled !== false, defaultPerOrder: d == null ? 1 : d };
}

/** One order's bag record as the console and the staff app show it (null when nothing recorded). */
export function bagView(rec) {
  if (!rec) return null;
  return {
    packed: rec.packed ?? null,
    out: rec.out ?? null,
    returned: rec.returned ?? null,
    packedAt: rec.packedAt || null,
    recordedAt: rec.recordedAt || null,
    byRole: rec.byRole || null,
    staffName: rec.staffName || null,
  };
}

export const bagsForOrder = (orderId) => bagView(getOps('bagCount', orderId));

/**
 * Save bag numbers on an order. Any of the three may be given; the others keep what was there.
 * @param {any} order
 * @param {{ packed?: number|null, out?: number|null, returned?: number|null }} counts
 * @param {{ staff?: any, soft?: boolean }} [opts] soft = never throw (the door path)
 */
export async function recordBags(order, counts, { staff, soft = false } = {}) {
  const prev = getOps('bagCount', order.id) || {};
  const now = new Date().toISOString();
  const packed = counts.packed === undefined ? (prev.packed ?? null) : count(counts.packed);
  const out = counts.out === undefined ? (prev.out ?? null) : count(counts.out);
  const returned = counts.returned === undefined ? (prev.returned ?? null) : count(counts.returned);
  const rec = {
    orderId: order.id,
    orderNumber: order.orderNumber || null,
    customerKey: customerKeyOf(order),
    customerId: order.customerId || null,
    communityId: order.address?.communityId || null,
    communityName: order.address?.communityName || null,
    tower: order.address?.block || null,
    deliveryDate: order.deliveryDate || null,
    packed,
    out,
    returned,
    packedAt: counts.packed !== undefined ? now : prev.packedAt || null,
    recordedAt:
      counts.out !== undefined || counts.returned !== undefined ? now : prev.recordedAt || null,
    byRole: staff?.role || prev.byRole || null,
    staffName: staff?.name || staff?.email || prev.staffName || null,
  };
  if (soft) return putOpsSoft('bagCount', order.id, rec);
  return putOps('bagCount', order.id, rec);
}

/**
 * Every household's bag position, from one pass over the records.
 * @returns {Map<string, { customerKey: string, out: number, returned: number, adjusted: number,
 *   held: number, lastDeliveryDate: string|null, lastOrderNumber: string|null,
 *   communityName: string|null, tower: string|null, customerId: string|null }>}
 */
export function bagBalances() {
  const delivered = new Map(
    listOrders()
      .filter((o) => o.status === 'DELIVERED')
      .map((o) => [o.id, o]),
  );
  const m = new Map();
  const row = (key) => {
    if (!m.has(key))
      m.set(key, {
        customerKey: key,
        customerId: null,
        out: 0,
        returned: 0,
        adjusted: 0,
        held: 0,
        lastDeliveryDate: null,
        lastOrderNumber: null,
        communityName: null,
        tower: null,
      });
    return m.get(key);
  };
  for (const r of listOps('bagCount')) {
    if (!r.customerKey) continue;
    const o = delivered.get(r.orderId);
    // Bags only leave with an order that was delivered; returns count wherever they were taken.
    if (!o && !(Number(r.returned) > 0)) continue;
    const e = row(r.customerKey);
    if (o) e.out += Number(r.out || 0);
    e.returned += Number(r.returned || 0);
    e.customerId = e.customerId || r.customerId || null;
    const day = o?.deliveryDate || r.deliveryDate || null;
    if (o && day && (!e.lastDeliveryDate || day >= e.lastDeliveryDate)) {
      e.lastDeliveryDate = day;
      e.lastOrderNumber = r.orderNumber || null;
      e.communityName = r.communityName || e.communityName;
      e.tower = r.tower || e.tower;
    }
    if (!e.communityName) e.communityName = r.communityName || null;
    if (!e.tower) e.tower = r.tower || null;
  }
  for (const a of listOps('bagAdjust')) {
    if (!a.customerKey) continue;
    const e = row(a.customerKey);
    e.adjusted += Number(a.delta || 0);
    e.customerId = e.customerId || a.customerId || null;
    if (!e.communityName) e.communityName = a.communityName || null;
    if (!e.tower) e.tower = a.tower || null;
  }
  for (const e of m.values()) e.held = e.out - e.returned + e.adjusted;
  return m;
}

/** Bags one household still has (never below zero for anything a customer sees). */
export function bagsHeldBy(customerKey) {
  if (!customerKey) return 0;
  return Math.max(0, bagBalances().get(customerKey)?.held || 0);
}

/** The household list and community totals the admin Bags page shows. */
export function bagsReport() {
  const all = [...bagBalances().values()];
  const households = all
    .filter((e) => e.held !== 0)
    .map((e) => {
      const c = e.customerId ? getCustomer(e.customerId) : null;
      return {
        customerKey: e.customerKey,
        customerName: c?.name || null,
        communityName: e.communityName,
        tower: e.tower,
        held: e.held,
        out: e.out,
        returned: e.returned,
        adjusted: e.adjusted,
        lastDeliveryDate: e.lastDeliveryDate,
        lastOrderNumber: e.lastOrderNumber,
      };
    })
    .sort(
      (a, b) =>
        b.held - a.held ||
        String(a.communityName || '').localeCompare(String(b.communityName || '')),
    );
  const byCommunity = new Map();
  for (const e of all) {
    const k = e.communityName || '—';
    const c = byCommunity.get(k) || {
      communityName: k,
      households: 0,
      held: 0,
      out: 0,
      returned: 0,
    };
    if (e.held > 0) c.households += 1;
    c.held += Math.max(0, e.held);
    c.out += e.out;
    c.returned += e.returned;
    byCommunity.set(k, c);
  }
  return {
    settings: bagSettings(),
    households,
    byCommunity: [...byCommunity.values()].sort((a, b) => b.held - a.held),
    totals: {
      households: households.filter((h) => h.held > 0).length,
      held: households.reduce((n, h) => n + Math.max(0, h.held), 0),
      out: all.reduce((n, e) => n + e.out, 0),
      returned: all.reduce((n, e) => n + e.returned, 0),
    },
  };
}

/**
 * An admin sets a household's count right ("they gave back three at the gate on Sunday"). Stored
 * as the difference, so every delivery before and after still counts. Durable.
 * @param {string} customerKey
 * @param {number} setTo  what the household really has now
 * @param {{ note: string, staff?: any }} meta
 */
export async function correctBags(customerKey, setTo, { note, staff }) {
  const now = bagBalances().get(customerKey);
  const current = now?.held || 0;
  const target = count(setTo) ?? 0;
  const delta = target - current;
  const id = `adj_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;
  const rec = await putOps('bagAdjust', id, {
    customerKey,
    customerId: now?.customerId || (getCustomer(customerKey) ? customerKey : null),
    communityName: now?.communityName || null,
    tower: now?.tower || null,
    from: current,
    to: target,
    delta,
    note,
    byRole: staff?.role || null,
    staffName: staff?.name || staff?.email || null,
    at: new Date().toISOString(),
  });
  return { from: current, to: target, delta, id: rec.id };
}
