/**
 * In-memory store for microgreens subscriptions and their weekly boxes (the enrollment side of the
 * module). One subscription = four weekly boxes = one month; each box becomes a normal Order when it
 * is generated (the cycle timer — phase 2). The change rules live in lib/subscription-math.js; this
 * store holds state and applies them.
 *
 * Durability: a `subscriptions-db.js` optional-table layer mirrors demand-db.js and is ready to
 * wire into persistence boot-hydration (phase 2). Writes call it defensively; in a memory-only
 * process (tests, local dev) they are no-ops. Money is integer paise.
 */
import { id } from './lib/ids.js';
import {
  DEFAULTS, computeSchedule, perBoxPaise, canSkip as mathCanSkip, applySkip,
  cancelPlan, isLocked, resumeSchedule,
} from './lib/subscription-math.js';
import { PACK_BY_ID, GREEN_BY_KEY, greenCard } from './data/microgreens-packs.js';
import { resolvedPack, effectiveSettings, resolveGreenImage } from './microgreens-admin-store.js';

/** @type {Map<string, any>} id -> subscription (boxes live on the subscription) */
const subscriptions = new Map();

/** Server day as an ISO string. Phase 2 moves this to the app's IST date util for a true cut-off. */
const todayIso = () => new Date().toISOString().slice(0, 10);

/** Fire-and-logged durable write; a no-op when there is no database (tests/dev). */
function save(_sub) {
  // Phase 2: subscriptionsDb.saveSubscription(_sub).catch((e) => console.error('[persist] subscription', e?.message));
}
function remove(_id) {
  // Phase 2: subscriptionsDb.deleteSubscription(_id).catch(() => {});
}

const newBox = (s) => ({
  id: id('box', 8), boxNumber: s.boxNumber, deliveryDate: s.deliveryDate,
  stage: 'Scheduled', orderId: null, greens: null,
});

const nextDelivery = (sub) =>
  sub.boxes.filter((b) => b.stage === 'Scheduled').map((b) => b.deliveryDate).sort()[0] || null;

const boxesLeft = (sub) => sub.boxes.filter((b) => b.stage === 'Scheduled').length;

/** Create a subscription (payment is wired in phase 2 — see routes). Prices and the schedule follow
 * the owner's current catalogue and settings (microgreens-admin-store). Returns {subscription} or
 * {error}. */
export function createSubscription({ customerId, planId, sizeKey, address = null, communityId = null, startDate = null, settings: override = {} }) {
  const plan = resolvedPack(planId);
  if (!plan || !plan.isActive) return { error: { status: 422, code: 'PLAN_NOT_FOUND', message: 'Unknown pack.' } };
  const size = plan.sizes.find((s) => s.key === sizeKey);
  if (!size) return { error: { status: 422, code: 'SIZE_NOT_FOUND', message: 'Choose a size.' } };
  const settings = { ...effectiveSettings(), ...override };
  const start = startDate || todayIso();
  const sub = {
    id: id('sub', 10), customerId, planId, planName: plan.name, sizeKey,
    pricePaise: size.pricePaise, taxRatePct: plan.taxRatePct ?? 0,
    address, communityId,
    status: 'Active', boxesTotal: settings.boxesTotal ?? DEFAULTS.boxesTotal,
    startDate: start, startedAt: new Date().toISOString(),
    skipsUsed: 0, pausedAt: null,
    boxes: computeSchedule(start, settings).map(newBox),
    settings,
    createdAt: new Date().toISOString(),
  };
  subscriptions.set(sub.id, sub);
  save(sub);
  return { subscription: sub };
}

export const listForCustomer = (customerId) =>
  [...subscriptions.values()].filter((s) => s.customerId === customerId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export const getById = (sid) => subscriptions.get(sid) || null;

/** Owner-checked fetch: the caller may only touch their own subscription. */
function own(sid, customerId) {
  const sub = subscriptions.get(sid);
  if (!sub || sub.customerId !== customerId) return { error: { status: 404, code: 'NOT_FOUND', message: 'Subscription not found.' } };
  return { sub };
}

export function skipBox(sid, customerId, boxNumber) {
  const o = own(sid, customerId); if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Active') return { error: { status: 409, code: 'NOT_ACTIVE', message: 'This subscription is not active.' } };
  const check = mathCanSkip(sub.boxes, boxNumber, todayIso(), { skipsUsed: sub.skipsUsed, ...sub.settings });
  if (!check.ok) return { error: { status: 409, code: check.code, message: check.message } };
  sub.boxes = applySkip(sub.boxes, boxNumber, sub.settings);
  sub.skipsUsed += 1;
  save(sub);
  return { subscription: sub };
}

export function pause(sid, customerId) {
  const o = own(sid, customerId); if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Active') return { error: { status: 409, code: 'NOT_ACTIVE', message: 'This subscription is not active.' } };
  sub.status = 'Paused';
  sub.pausedAt = todayIso();
  save(sub);
  return { subscription: sub };
}

export function resume(sid, customerId, resumeDate) {
  const o = own(sid, customerId); if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Paused') return { error: { status: 409, code: 'NOT_PAUSED', message: 'This subscription is not paused.' } };
  const scheduled = sub.boxes.filter((b) => b.stage === 'Scheduled').sort((a, b) => a.boxNumber - b.boxNumber);
  const fresh = resumeSchedule(resumeDate || todayIso(), scheduled.length, scheduled[0]?.boxNumber ?? sub.boxes.length + 1, sub.settings);
  scheduled.forEach((b, i) => { b.deliveryDate = fresh[i].deliveryDate; });
  sub.status = 'Active';
  sub.pausedAt = null;
  save(sub);
  return { subscription: sub };
}

/** Change the size for boxes still outside the notice window (R7); returns the per-remaining diff. */
export function changeSize(sid, customerId, sizeKey) {
  const o = own(sid, customerId); if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Active') return { error: { status: 409, code: 'NOT_ACTIVE', message: 'This subscription is not active.' } };
  const plan = resolvedPack(sub.planId);
  const size = plan?.sizes.find((s) => s.key === sizeKey);
  if (!size) return { error: { status: 422, code: 'SIZE_NOT_FOUND', message: 'Choose a size.' } };
  if (sizeKey === sub.sizeKey) return { subscription: sub, priceDiffPaise: 0 };
  const open = sub.boxes.filter((b) => b.stage === 'Scheduled' && !isLocked(b.deliveryDate, todayIso(), sub.settings)).length;
  const per = perBoxPaise(size.pricePaise, sub.settings) - perBoxPaise(sub.pricePaise, sub.settings);
  sub.sizeKey = sizeKey;
  sub.pricePaise = size.pricePaise;
  save(sub);
  // Phase 2: collect the difference (or credit the wallet) for `open` boxes via the payment rails.
  return { subscription: sub, priceDiffPaise: per * open };
}

/** Cancel: boxes inside the window still deliver, the rest refund to wallet (R8/R13). */
export function cancel(sid, customerId) {
  const o = own(sid, customerId); if (o.error) return o;
  const sub = o.sub;
  if (sub.status === 'Cancelled' || sub.status === 'Ended') return { error: { status: 409, code: 'ALREADY_ENDED', message: 'This subscription has already ended.' } };
  const plan = cancelPlan(sub.boxes, todayIso(), sub.pricePaise, sub.settings);
  const refundIds = new Set(plan.refund.map((b) => b.id));
  sub.boxes.forEach((b) => { if (refundIds.has(b.id)) b.stage = 'Refunded'; });
  sub.status = 'Cancelled';
  sub.cancelledAt = new Date().toISOString();
  sub.refundPaise = plan.refundPaise;
  save(sub);
  // Phase 2: credit sub.refundPaise to the Fooducia wallet (WalletLedger source 'SUBSCRIPTION').
  return { subscription: sub, refundPaise: plan.refundPaise, delivering: plan.deliver.length };
}

/** The customer-facing shape of a subscription (M7). */
export function view(sub) {
  const plan = PACK_BY_ID[sub.planId];
  return {
    id: sub.id, planId: sub.planId, planName: sub.planName, sizeKey: sub.sizeKey,
    status: sub.status, pricePaise: sub.pricePaise, taxRatePct: sub.taxRatePct,
    boxesTotal: sub.boxesTotal, boxesLeft: boxesLeft(sub), nextDeliveryDate: nextDelivery(sub),
    skipsUsed: sub.skipsUsed, pausedAt: sub.pausedAt,
    boxes: sub.boxes.map((b) => ({ boxNumber: b.boxNumber, deliveryDate: b.deliveryDate, stage: b.stage, orderId: b.orderId })),
    thisWeeksGreens: (plan?.greens || [])
      .map((k) => GREEN_BY_KEY[k])
      .filter(Boolean)
      .map(greenCard)
      .map((g) => ({ ...g, image: resolveGreenImage(g.key) ?? g.image ?? null })),
    greensProvisional: !!plan?.provisional,
    communityId: sub.communityId,
  };
}

/** Test seam: wipe the store between tests. */
export function _reset() { subscriptions.clear(); }
