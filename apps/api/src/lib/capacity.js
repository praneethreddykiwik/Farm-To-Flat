/**
 * Rapture7 WP-15 — morning load (Build List item 20).
 *   - The capacity flag shows at 80% of the kilos a morning can carry (a setting; was 90%).
 *   - Staff get ONE alert the first time a delivery morning reaches 27 orders (a setting), so a
 *     second van or an earlier start can be arranged before the cut-off.
 *   - Items sold by the bunch, piece, dozen or pack count toward kilos at an average weight per
 *     unit type (a setting, an estimate) — nothing is stored per product.
 */
import { listOrders } from '../store.js';
import { getOps, getSettings, putOps } from '../ops-store.js';
import { notifyAdmins } from './staff-notify.js';

export const UNIT_KG_DEFAULTS = { KG: 1, BUNCH: 0.25, PIECE: 0.5, DOZEN: 0.6, PACK: 0.25 };
const COUNTS = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);

export function loadSettings() {
  const s = getSettings('report') || {};
  return {
    capacityKg: Number(s.capacityKgPerMorning) || 100,
    flagPct: Number(s.capacityFlagPct ?? 80),
    ordersAlert: Number(s.ordersAlertPerMorning ?? 27),
    unitKg: { ...UNIT_KG_DEFAULTS, ...(s.unitKg || {}) },
  };
}

/** Kilos for one order line: real kilos for KG items, the unit-type average for the rest. */
export function kgOfLine(it, unit, unitKg = loadSettings().unitKg) {
  const u = unit || it.unit || 'KG';
  return (Number(it.quantity) || 0) * (Number(unitKg[u]) || 0);
}

/** Called after an order is placed: one staff alert per morning at the order threshold. */
export async function checkMorningLoad(date) {
  if (!date) return false;
  const { ordersAlert } = loadSettings();
  if (!(ordersAlert > 0)) return false;
  const id = `load-${date}`;
  if (getOps('reminder', id)) return false;
  const n = listOrders().filter((o) => o.deliveryDate === date && COUNTS.has(o.status)).length;
  if (n < ordersAlert) return false;
  await putOps('reminder', id, {
    at: new Date().toISOString(),
    channel: 'STAFF',
    slot: 'morning_load',
    note: `${n} orders`,
  });
  notifyAdmins({
    key: id,
    title: `${n} orders for ${date}`,
    body: `The morning has reached ${ordersAlert} orders. Check packing hands and vans before the 9 PM cut-off.`,
    data: { kind: 'MORNING_LOAD', date },
  });
  return true;
}
