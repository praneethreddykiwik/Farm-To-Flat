/**
 * In-memory store for microgreens subscriptions and their weekly boxes (the enrollment side of the
 * module). One subscription = four weekly boxes = one month; each box becomes a normal Order when it
 * is generated (the cycle timer — a later increment). The change rules live in
 * lib/subscription-math.js; this store holds state and applies them.
 *
 * Durability (subscriptions-db.js, one optional table mirroring demand-db.js): the money-critical
 * writes — create-on-payment and cancel-and-refund — are AWAITED, and the subscription is committed
 * to memory only once the row is on disk (persist-first, like demand-store), so a paid or refunded
 * state cannot vanish on a restart. The low-stakes changes (skip/pause/resume/size) write
 * fire-and-logged. In a memory-only process (tests, local dev) every write is a no-op. Money is
 * integer paise.
 */
import { id } from './lib/ids.js';
import {
  DEFAULTS, computeSchedule, perBoxPaise, canSkip as mathCanSkip, applySkip,
  cancelPlan, isLocked, resumeSchedule,
} from './lib/subscription-math.js';
import { PACK_BY_ID, GREEN_BY_KEY, greenCard } from './data/microgreens-packs.js';
import { resolvedPack, effectiveSettings, resolveGreenImage } from './microgreens-admin-store.js';
import { subscriptionsDb } from './subscriptions-db.js';

/** @type {Map<string, any>} id -> subscription (boxes live on the subscription) */
const subscriptions = new Map();

/** Server day as an ISO string. A later increment moves this to the app's IST date util for a true cut-off. */
const todayIso = () => new Date().toISOString().slice(0, 10);

/**
 * Durable write for the money-critical paths: awaited, and it throws when a configured database
 * refuses it, so the caller can refuse to commit. A no-op (resolves false) when there is no database.
 */
const saveDurable = (sub) => subscriptionsDb.saveSubscription(sub);

/** Fire-and-logged write for the low-stakes changes; a lost one just reverts on the next restart. */
function save(sub) {
  // eslint-disable-next-line no-console
  subscriptionsDb.saveSubscription(sub).catch((e) => console.error('[persist] subscription', e?.message));
}

/**
 * Replace the store with what the database holds (boot). `null` means the table is not there yet —
 * stay empty and dormant, exactly as the demand store does when its tables are missing.
 * @param {{ subscriptions: any[]|null }} loaded
 */
export function hydrateSubscriptions(loaded) {
  subscriptions.clear();
  for (const s of loaded?.subscriptions || []) subscriptions.set(s.id, s);
}

const newBox = (s) => ({
  id: id('box', 8), boxNumber: s.boxNumber, deliveryDate: s.deliveryDate,
  stage: 'Scheduled', orderId: null, greens: null,
});

const nextDelivery = (sub) =>
  sub.boxes.filter((b) => b.stage === 'Scheduled').map((b) => b.deliveryDate).sort()[0] || null;

const boxesLeft = (sub) => sub.boxes.filter((b) => b.stage === 'Scheduled').length;

/** Create a subscription once its first month is paid (called from lib/capture.js, never at enrol).
 * Prices and the schedule follow the owner's current catalogue and settings (microgreens-admin-store);
 * `paymentId`/`paidPaise` tie it to the capture that created it. Returns {subscription} or {error}. */
export async function createSubscription({ customerId, planId, sizeKey, address = null, communityId = null, startDate = null, paymentId = null, paidPaise = null, settings: override = {} }) {
  const plan = resolvedPack(planId);
  if (!plan || !plan.isActive) return { error: { status: 422, code: 'PLAN_NOT_FOUND', message: 'Unknown pack.' } };
  const size = plan.sizes.find((s) => s.key === sizeKey);
  if (!size) return { error: { status: 422, code: 'SIZE_NOT_FOUND', message: 'Choose a size.' } };
  const settings = { ...effectiveSettings(), ...override };
  const start = startDate || todayIso();
  const sub = {
    id: id('sub', 10), customerId, planId, planName: plan.name, sizeKey,
    pricePaise: size.pricePaise, taxRatePct: plan.taxRatePct ?? 0,
    paidPaise: paidPaise ?? size.pricePaise, paymentId,
    address, communityId,
    status: 'Active', boxesTotal: settings.boxesTotal ?? DEFAULTS.boxesTotal,
    startDate: start, startedAt: new Date().toISOString(),
    skipsUsed: 0, pausedAt: null,
    boxes: computeSchedule(start, settings).map(newBox),
    settings,
    createdAt: new Date().toISOString(),
  };
  // Persist FIRST: a paid subscription must be on disk before we acknowledge it, so it cannot vanish
  // on the next restart. If a configured database refuses the write, commit nothing and let the
  // caller (capture.js) return the money to the wallet.
  try {
    await saveDurable(sub);
  } catch {
    return { error: { status: 503, code: 'PERSIST_FAILED', message: 'We could not save your subscription.' } };
  }
  subscriptions.set(sub.id, sub);
  return { subscription: sub };
}

export const listForCustomer = (customerId) =>
  [...subscriptions.values()].filter((s) => s.customerId === customerId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** Every subscription, newest first — for the ops admin list (read-only). */
export const listAll = () =>
  [...subscriptions.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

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

/** Cancel: boxes inside the window still deliver, the rest refund to wallet (R8/R13). The wallet
 * credit itself is the route's job (DELETE /subscriptions/:id), done only after this resolves. */
export async function cancel(sid, customerId) {
  const o = own(sid, customerId); if (o.error) return o;
  const sub = o.sub;
  if (sub.status === 'Cancelled' || sub.status === 'Ended') return { error: { status: 409, code: 'ALREADY_ENDED', message: 'This subscription has already ended.' } };
  const plan = cancelPlan(sub.boxes, todayIso(), sub.pricePaise, sub.settings);
  const refundIds = new Set(plan.refund.map((b) => b.id));
  const next = {
    ...sub,
    boxes: sub.boxes.map((b) => (refundIds.has(b.id) ? { ...b, stage: 'Refunded' } : b)),
    status: 'Cancelled',
    cancelledAt: new Date().toISOString(),
    refundPaise: plan.refundPaise,
  };
  // Persist FIRST: the route credits the wallet only after this resolves, so a refund can never be
  // given for a cancel that a restart would quietly undo.
  try {
    await saveDurable(next);
  } catch {
    return { error: { status: 503, code: 'PERSIST_FAILED', message: 'We could not cancel the subscription just now — please try again.' } };
  }
  subscriptions.set(sub.id, next);
  return { subscription: next, refundPaise: plan.refundPaise, delivering: plan.deliver.length };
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
