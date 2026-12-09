/**
 * Rapture7 WP-13 — the farm-to-door tracker (Build List item 24).
 *
 *   Placed → Locked at 9 PM → Harvested overnight → Sorted and packed → On its way → Delivered
 *
 * Every stage after "Locked" moves on a staff tap, never on a timer: "Harvested" is tapped once per
 * farm batch (with a photo and a note), and the rest are the order statuses the board already moves.
 * "Locked" is simply the cut-off having passed — nothing is sent for it.
 *
 * Also here: what happens when an item is short at packing (the customer's checkout choice —
 * replace with something similar, or refund), and the "running late" message staff can send before
 * 11 AM. All of it lives in OpsRecords and the order's saved timeline: no database change.
 */
import { getProduct } from '../store.js';
import { getOps, listOps, putOps } from '../ops-store.js';
import { track } from './events.js';

export const STAGES = ['PLACED', 'LOCKED', 'HARVESTED', 'PACKED', 'ON_ITS_WAY', 'DELIVERED'];
const LIVE = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
const STATUS_STAGE = { PACKING: 'PACKED', OUT_FOR_DELIVERY: 'ON_ITS_WAY', DELIVERED: 'DELIVERED' };

const farmKey = (farm) =>
  String(farm || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'all';

/** The farm a product comes from, as the batches name it. */
const farmOfItem = (i) => getProduct(i.productId)?.farm || null;

/** Harvest batches for a delivery morning. */
export const harvestBatches = (date) =>
  listOps('harvestBatch')
    .filter((b) => b.date === date)
    .sort((a, b) => (a.at < b.at ? -1 : 1));

/** The batch that covers this order: one for one of its farms, or one for every farm. */
export function harvestFor(order) {
  const batches = harvestBatches(order.deliveryDate);
  if (!batches.length) return null;
  const farms = new Set((order.items || []).map(farmOfItem).filter(Boolean).map(farmKey));
  return (
    batches.find((b) => b.farmKey !== 'all' && farms.has(b.farmKey)) ||
    batches.find((b) => b.farmKey === 'all') ||
    null
  );
}

/** Orders a batch moves to "Harvested" (still before packing, on that morning). */
export function ordersForBatch(orders, batch) {
  return orders.filter(
    (o) =>
      o.deliveryDate === batch.date &&
      o.status === 'CONFIRMED' &&
      (batch.farmKey === 'all' ||
        (o.items || []).some((i) => farmKey(farmOfItem(i)) === batch.farmKey)),
  );
}

/**
 * Record a harvest batch (a staff tap). Returns the batch. A second tap for the same morning and
 * farm replaces the note and photo, and does not record the stage change again.
 */
export async function recordHarvest({ date, farm, note, photo, by }, orders) {
  const key = farmKey(farm);
  const id = `${date}:${key}`;
  const before = getOps('harvestBatch', id);
  const batch = {
    date,
    farm: farm ? String(farm).trim() : null,
    farmKey: key,
    note: note ? String(note).trim() : null,
    photo: photo || before?.photo || null,
    at: before?.at || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    by: by || null,
  };
  await putOps('harvestBatch', id, batch);
  if (!before)
    for (const o of ordersForBatch(orders, batch))
      track(
        'order_stage_changed',
        { order_id: o.id, stage: 'HARVESTED', farm: batch.farm, by_staff: true },
        { customerId: o.customerId || null },
      );
  return { id, ...batch };
}

/** order_stage_changed for a status the board moved (one place: admin notifyCustomer). */
export function trackStage(order) {
  const stage = STATUS_STAGE[order.status];
  if (!stage) return;
  const leftAtDoor = (order.timeline || []).some((t) => t?.status === 'DELIVERED' && t.leftAtDoor);
  track(
    'order_stage_changed',
    {
      order_id: order.id,
      stage,
      by_staff: true,
      ...(stage === 'DELIVERED' ? { left_at_door: leftAtDoor } : {}),
    },
    { customerId: order.customerId || null },
  );
}

/** What the short-item entries on the order's timeline say, for messages and the app. */
export function shortsOf(order) {
  return (order.timeline || []).filter((t) => t?.short).map((t) => t.short);
}

/** "Coriander was short this morning. We replaced it with mint." — one per short item. */
export function shortSentences(order) {
  return shortsOf(order).map((s) =>
    s.outcome === 'REPLACED'
      ? `${s.name} was short this morning. We replaced it with ${s.replacedWith}.`
      : s.refundedPaise > 0
        ? `${s.name} was short this morning. We refunded ₹${Math.round(s.refundedPaise / 100)} to your wallet.`
        : `${s.name} was short this morning. We took it off your bill.`,
  );
}

/** The running-late message sent for an order's morning, if any. */
export const lateNoticeFor = (order) =>
  getOps('lateNotice', `${order.deliveryDate}:${order.address?.communityId || 'all'}`) ||
  getOps('lateNotice', `${order.deliveryDate}:all`) ||
  null;

/**
 * The tracker the app draws. `harvest.photo` is a storage path here; the route turns it into a
 * signed link. No clock times: the stages say what happened, not when.
 * @param {any} order
 * @param {{ pastCutoff: boolean }} ctx
 */
export function trackerFor(order, { pastCutoff }) {
  if (!LIVE.has(order.status)) return null;
  const harvest = harvestFor(order);
  const statusStage = STATUS_STAGE[order.status];
  const reached = statusStage
    ? STAGES.indexOf(statusStage)
    : harvest
      ? STAGES.indexOf('HARVESTED')
      : pastCutoff
        ? STAGES.indexOf('LOCKED')
        : 0;
  return {
    stages: STAGES.map((key, i) => ({ key, done: i <= reached, current: i === reached })),
    harvest: harvest ? { note: harvest.note, photo: harvest.photo, farm: harvest.farm } : null,
    shorts: shortsOf(order),
    late: order.status !== 'DELIVERED' && !!lateNoticeFor(order),
  };
}
