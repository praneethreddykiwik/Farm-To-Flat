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
  DEFAULTS,
  computeSchedule,
  perBoxPaise,
  canSkip as mathCanSkip,
  applySkip,
  cancelPlan,
  isLocked,
  resumeSchedule,
  addDays,
  daysBetween,
  TRACKER_FLOW,
  PENDING_STAGES,
  canAdvanceTo,
  displayStage,
  renewByDate,
  shiftToDeliveryDay,
} from './lib/subscription-math.js';
import { PACK_BY_ID, GREEN_BY_KEY, greenCard } from './data/microgreens-packs.js';
import { resolvedPack, effectiveSettings, resolveGreenImage } from './microgreens-admin-store.js';
import { subscriptionsDb } from './subscriptions-db.js';
import { trackSub } from './lib/subscription-events.js';
import { istInstantMs } from './lib/dates.js';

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
  subscriptionsDb
    .saveSubscription(sub)
    .catch((e) => console.error('[persist] subscription', e?.message));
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
  id: id('box', 8),
  boxNumber: s.boxNumber,
  deliveryDate: s.deliveryDate,
  stage: 'Scheduled',
  orderId: null,
  greens: null,
  history: [],
});

/** The earliest date of a box still owed to the household (not delivered/skipped/refunded). */
const nextDelivery = (sub) =>
  sub.boxes
    .filter((b) => PENDING_STAGES.has(b.stage))
    .map((b) => b.deliveryDate)
    .sort()[0] || null;

/** Boxes still owed this month (pending delivery), not only the untouched Scheduled ones. */
const boxesLeft = (sub) => sub.boxes.filter((b) => PENDING_STAGES.has(b.stage)).length;

/** Append one line to a box's tracker history (who moved it where, when, and why). */
function pushHistory(box, stage, reason, actor) {
  (box.history ||= []).push({
    stage,
    reason: reason || null,
    actor: actor || 'admin',
    at: new Date().toISOString(),
  });
}

/** Create a subscription once its first month is paid (called from lib/capture.js, never at enrol).
 * Prices and the schedule follow the owner's current catalogue and settings (microgreens-admin-store);
 * `paymentId`/`paidPaise` tie it to the capture that created it. Returns {subscription} or {error}. */
export async function createSubscription({
  customerId,
  planId,
  sizeKey,
  address = null,
  communityId = null,
  startDate = null,
  paymentId = null,
  paidPaise = null,
  settings: override = {},
}) {
  const plan = resolvedPack(planId);
  if (!plan || !plan.isActive)
    return { error: { status: 422, code: 'PLAN_NOT_FOUND', message: 'Unknown pack.' } };
  const size = plan.sizes.find((s) => s.key === sizeKey);
  if (!size) return { error: { status: 422, code: 'SIZE_NOT_FOUND', message: 'Choose a size.' } };
  const settings = { ...effectiveSettings(), ...override };
  const start = startDate || todayIso();
  const sub = {
    id: id('sub', 10),
    customerId,
    planId,
    planName: plan.name,
    sizeKey,
    pricePaise: size.pricePaise,
    taxRatePct: plan.taxRatePct ?? 0,
    paidPaise: paidPaise ?? size.pricePaise,
    paymentId,
    address,
    communityId,
    status: 'Active',
    boxesTotal: settings.boxesTotal ?? DEFAULTS.boxesTotal,
    startDate: start,
    startedAt: new Date().toISOString(),
    skipsUsed: 0,
    pausedAt: null,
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
    return {
      error: {
        status: 503,
        code: 'PERSIST_FAILED',
        message: 'We could not save your subscription.',
      },
    };
  }
  subscriptions.set(sub.id, sub);
  return { subscription: sub };
}

export const listForCustomer = (customerId) =>
  [...subscriptions.values()]
    .filter((s) => s.customerId === customerId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/** Every subscription, newest first — for the ops admin list (read-only). */
export const listAll = () =>
  [...subscriptions.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

export const getById = (sid) => subscriptions.get(sid) || null;

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Capacity & waitlist (R20). The owner caps how many subscriptions may start in a day and how many
// may run at once (M3 settings capNewPerDay / capActive; 0 = no limit). When a cap is reached the
// app offers "Join the waitlist" in place of "Subscribe", and enrolment records the interest instead
// of taking money. In-memory for phase 1 (durable with the rest of the write-behind layer); the
// owner sees the list and the counts on the dashboard.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** customerId -> { customerId, planId, sizeKey, communityId, at } — one standing entry per household. */
const waitlist = new Map();

/** Subscriptions counting against the "active at once" cap. */
export const activeCount = () =>
  [...subscriptions.values()].filter((s) => s.status === 'Active').length;

const startedOn = (sub, day) => (sub.startedAt || sub.createdAt || '').slice(0, 10) === day;

/** Subscriptions that began today, counting against the "new per day" cap. */
export const newTodayCount = (today = todayIso()) =>
  [...subscriptions.values()].filter((s) => startedOn(s, today)).length;

/**
 * Whether new subscriptions are open as of `today`, against the owner's caps (R20). A cap of 0 means
 * no limit. `full` is true when either cap is reached, and `reason` says which one.
 */
export function capacityState(today = todayIso()) {
  const { capActive = 0, capNewPerDay = 0 } = effectiveSettings();
  const active = activeCount();
  const newToday = newTodayCount(today);
  let reason = null;
  if (capActive > 0 && active >= capActive) reason = 'ACTIVE_FULL';
  else if (capNewPerDay > 0 && newToday >= capNewPerDay) reason = 'DAILY_FULL';
  return { active, newToday, capActive, capNewPerDay, full: !!reason, reason };
}

/** Record a household's interest when at capacity (R20). Idempotent per household; returns the entry. */
export function joinWaitlist(
  customerId,
  { planId = null, sizeKey = null, communityId = null } = {},
) {
  const existing = waitlist.get(customerId);
  const entry = existing || { customerId, at: new Date().toISOString() };
  entry.planId = planId;
  entry.sizeKey = sizeKey;
  entry.communityId = communityId;
  waitlist.set(customerId, entry);
  // R20/M20: record the join once per household, so the dashboard can count unmet demand by pack.
  if (!existing)
    trackSub('waitlist_joined', { id: null, customerId, communityId, planId, sizeKey }, {});
  return { entry, already: !!existing };
}

/** The standing waitlist, earliest first (owner view). */
export const listWaitlist = () => [...waitlist.values()].sort((a, b) => (a.at < b.at ? -1 : 1));
export const waitlistCount = () => waitlist.size;

/** Owner-checked fetch: the caller may only touch their own subscription. */
function own(sid, customerId) {
  const sub = subscriptions.get(sid);
  if (!sub || sub.customerId !== customerId)
    return { error: { status: 404, code: 'NOT_FOUND', message: 'Subscription not found.' } };
  return { sub };
}

export function skipBox(sid, customerId, boxNumber) {
  const o = own(sid, customerId);
  if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Active')
    return {
      error: { status: 409, code: 'NOT_ACTIVE', message: 'This subscription is not active.' },
    };
  const check = mathCanSkip(sub.boxes, boxNumber, todayIso(), {
    skipsUsed: sub.skipsUsed,
    ...sub.settings,
  });
  if (!check.ok) {
    // A skip tried inside the notice window (or over the allowance) is a recorded refusal (M20).
    trackSub('change_refused', sub, { tried: 'skip', box_number: boxNumber, reason: check.code });
    return { error: { status: 409, code: check.code, message: check.message } };
  }
  sub.boxes = applySkip(sub.boxes, boxNumber, sub.settings);
  sub.skipsUsed += 1;
  save(sub);
  const moved = sub.boxes.find((b) => b.boxNumber === boxNumber);
  trackSub('box_skipped', sub, { box_number: boxNumber, new_date: moved?.deliveryDate || null });
  return { subscription: sub };
}

export function pause(sid, customerId) {
  const o = own(sid, customerId);
  if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Active')
    return {
      error: { status: 409, code: 'NOT_ACTIVE', message: 'This subscription is not active.' },
    };
  sub.status = 'Paused';
  sub.pausedAt = todayIso();
  save(sub);
  trackSub('subscription_paused', sub, { boxes_affected: boxesLeft(sub) });
  return { subscription: sub };
}

export function resume(sid, customerId, resumeDate) {
  const o = own(sid, customerId);
  if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Paused')
    return {
      error: { status: 409, code: 'NOT_PAUSED', message: 'This subscription is not paused.' },
    };
  const scheduled = sub.boxes
    .filter((b) => b.stage === 'Scheduled')
    .sort((a, b) => a.boxNumber - b.boxNumber);
  const fresh = resumeSchedule(
    resumeDate || todayIso(),
    scheduled.length,
    scheduled[0]?.boxNumber ?? sub.boxes.length + 1,
    sub.settings,
  );
  scheduled.forEach((b, i) => {
    b.deliveryDate = fresh[i].deliveryDate;
  });
  sub.status = 'Active';
  sub.pausedAt = null;
  save(sub);
  trackSub('subscription_resumed', sub, { next_delivery_date: nextDelivery(sub) });
  return { subscription: sub };
}

/**
 * Price a size change WITHOUT applying it (R7): the per-box difference × the boxes still open to
 * change. `diffPaise > 0` means the household owes the difference (collected before the larger boxes
 * are scheduled); `< 0` means a wallet credit is due; `0` means no change. Lets the route decide
 * whether to open a payment sheet or apply straight away.
 */
export function quoteSizeChange(sid, customerId, sizeKey) {
  const o = own(sid, customerId);
  if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Active')
    return {
      error: { status: 409, code: 'NOT_ACTIVE', message: 'This subscription is not active.' },
    };
  const plan = resolvedPack(sub.planId);
  const size = plan?.sizes.find((s) => s.key === sizeKey);
  if (!size) return { error: { status: 422, code: 'SIZE_NOT_FOUND', message: 'Choose a size.' } };
  const open = sub.boxes.filter(
    (b) => b.stage === 'Scheduled' && !isLocked(b.deliveryDate, todayIso(), sub.settings),
  ).length;
  const perDiff =
    perBoxPaise(size.pricePaise, sub.settings) - perBoxPaise(sub.pricePaise, sub.settings);
  return {
    sub,
    fromSize: sub.sizeKey,
    toSize: sizeKey,
    open,
    diffPaise: sizeKey === sub.sizeKey ? 0 : perDiff * open,
  };
}

/** Change the size for boxes still outside the notice window (R7); returns the per-remaining diff. */
export function changeSize(sid, customerId, sizeKey) {
  const o = own(sid, customerId);
  if (o.error) return o;
  const sub = o.sub;
  if (sub.status !== 'Active')
    return {
      error: { status: 409, code: 'NOT_ACTIVE', message: 'This subscription is not active.' },
    };
  const plan = resolvedPack(sub.planId);
  const size = plan?.sizes.find((s) => s.key === sizeKey);
  if (!size) return { error: { status: 422, code: 'SIZE_NOT_FOUND', message: 'Choose a size.' } };
  if (sizeKey === sub.sizeKey) return { subscription: sub, priceDiffPaise: 0 };
  const open = sub.boxes.filter(
    (b) => b.stage === 'Scheduled' && !isLocked(b.deliveryDate, todayIso(), sub.settings),
  ).length;
  const fromSize = sub.sizeKey;
  const per =
    perBoxPaise(size.pricePaise, sub.settings) - perBoxPaise(sub.pricePaise, sub.settings);
  sub.sizeKey = sizeKey;
  sub.pricePaise = size.pricePaise;
  save(sub);
  trackSub('pack_changed', sub, {
    from_size: fromSize,
    to_size: sizeKey,
    amount_paise: per * open,
  });
  // The money for the difference is handled by the caller (routes/subscriptions.js): a larger size
  // is paid up front and this runs on capture; a smaller size credits the wallet here-after.
  return { subscription: sub, priceDiffPaise: per * open };
}

/** Cancel: boxes inside the window still deliver, the rest refund to wallet (R8/R13). The wallet
 * credit itself is the route's job (DELETE /subscriptions/:id), done only after this resolves. */
export async function cancel(sid, customerId, reason = null) {
  const o = own(sid, customerId);
  if (o.error) return o;
  const sub = o.sub;
  if (sub.status === 'Cancelled' || sub.status === 'Ended')
    return {
      error: {
        status: 409,
        code: 'ALREADY_ENDED',
        message: 'This subscription has already ended.',
      },
    };
  const plan = cancelPlan(sub.boxes, todayIso(), sub.pricePaise, sub.settings);
  const refundIds = new Set(plan.refund.map((b) => b.id));
  const next = {
    ...sub,
    boxes: sub.boxes.map((b) => (refundIds.has(b.id) ? { ...b, stage: 'Refunded' } : b)),
    status: 'Cancelled',
    cancelReason: reason || null,
    cancelledAt: new Date().toISOString(),
    refundPaise: plan.refundPaise,
  };
  // Persist FIRST: the route credits the wallet only after this resolves, so a refund can never be
  // given for a cancel that a restart would quietly undo.
  try {
    await saveDurable(next);
  } catch {
    return {
      error: {
        status: 503,
        code: 'PERSIST_FAILED',
        message: 'We could not cancel the subscription just now — please try again.',
      },
    };
  }
  subscriptions.set(sub.id, next);
  trackSub('subscription_cancelled', next, {
    reason: reason || 'not_given',
    boxes_still_to_deliver: plan.deliver.length,
    amount_refunded_paise: plan.refundPaise,
  });
  return { subscription: next, refundPaise: plan.refundPaise, delivering: plan.deliver.length };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Admin box tracking (M12/M19). Staff walk each box along the tracker, move or skip it, add a
// replacement or refund one to the wallet — every action stores a reason and records an event
// (M20). These are STAFF ops: no owner check (the /microgreens routes are already ADMIN_UP), but
// the wallet credit for a refund stays in the route, as the cancel refund does.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Flatten boxes across every subscription in a date range, earliest first — the admin board (M19). */
export function adminListBoxes({ from = null, to = null } = {}) {
  const rows = [];
  for (const sub of subscriptions.values()) {
    for (const b of sub.boxes) {
      if (from && b.deliveryDate < from) continue;
      if (to && b.deliveryDate > to) continue;
      rows.push({
        subscriptionId: sub.id,
        boxId: b.id,
        boxNumber: b.boxNumber,
        customerId: sub.customerId,
        planId: sub.planId,
        planName: sub.planName,
        sizeKey: sub.sizeKey,
        communityId: sub.communityId,
        subStatus: sub.status,
        deliveryDate: b.deliveryDate,
        stage: b.stage,
        stageLabel: displayStage(b),
        orderId: b.orderId || null,
        history: b.history || [],
      });
    }
  }
  return rows.sort((a, b) =>
    a.deliveryDate < b.deliveryDate
      ? -1
      : a.deliveryDate > b.deliveryDate
        ? 1
        : a.boxNumber - b.boxNumber,
  );
}

/** Resolve a (subscription, box) pair or an {error} the route can fail() with. */
function findBox(subId, boxId) {
  const sub = subscriptions.get(subId);
  if (!sub)
    return { error: { status: 404, code: 'NOT_FOUND', message: 'Subscription not found.' } };
  const box = sub.boxes.find((b) => b.id === boxId);
  if (!box) return { error: { status: 404, code: 'BOX_NOT_FOUND', message: 'Box not found.' } };
  return { sub, box };
}

/** Walk a box forward along the tracker (M12): Scheduled→Sown→Harvested→On its way→Delivered. */
export function adminAdvanceBox(subId, boxId, toStage, { reason = null, actor = 'admin' } = {}) {
  const f = findBox(subId, boxId);
  if (f.error) return f;
  const { sub, box } = f;
  if (!TRACKER_FLOW.includes(toStage))
    return { error: { status: 422, code: 'BAD_STAGE', message: 'Unknown stage.' } };
  if (box.stage === toStage) return { subscription: sub, box };
  if (!canAdvanceTo(box.stage, toStage))
    return {
      error: {
        status: 409,
        code: 'NOT_FORWARD',
        message: `A ${box.stage} box cannot move to ${toStage}.`,
      },
    };
  box.stage = toStage;
  pushHistory(box, toStage, reason, actor);
  save(sub);
  const evName = {
    Sown: 'box_sown',
    Harvested: 'box_harvested',
    OnWay: 'box_handed_over',
    Delivered: 'box_delivered',
  }[toStage];
  if (evName)
    trackSub(evName, sub, {
      box_number: box.boxNumber,
      delivery_date: box.deliveryDate,
      ...(reason ? { reason } : {}),
    });
  return { subscription: sub, box };
}

/** Move a not-yet-delivered box to a new delivery date (R3 non-delivery day, R24 late tray). */
export function adminMoveBox(subId, boxId, newDate, { reason = null, actor = 'admin' } = {}) {
  const f = findBox(subId, boxId);
  if (f.error) return f;
  const { sub, box } = f;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(newDate)))
    return { error: { status: 422, code: 'BAD_DATE', message: 'Give an ISO date.' } };
  if (!PENDING_STAGES.has(box.stage))
    return {
      error: { status: 409, code: 'BOX_CLOSED', message: 'That box can no longer be moved.' },
    };
  box.deliveryDate = newDate;
  box.moved = true;
  pushHistory(box, box.stage, reason ? `moved: ${reason}` : 'moved', actor);
  save(sub);
  trackSub('box_scheduled', sub, {
    box_number: box.boxNumber,
    delivery_date: newDate,
    moved: true,
    ...(reason ? { reason } : {}),
  });
  return { subscription: sub, box };
}

/** Staff skip a box (R24 crop failure / non-delivery): it will not be delivered; a reason is kept. */
export function adminSkipBox(subId, boxId, { reason = null, actor = 'admin' } = {}) {
  const f = findBox(subId, boxId);
  if (f.error) return f;
  const { sub, box } = f;
  if (!PENDING_STAGES.has(box.stage))
    return {
      error: { status: 409, code: 'BOX_CLOSED', message: 'That box can no longer be skipped.' },
    };
  box.stage = 'Skipped';
  pushHistory(box, 'Skipped', reason, actor);
  save(sub);
  trackSub('box_skipped', sub, {
    box_number: box.boxNumber,
    by: 'staff',
    ...(reason ? { reason } : {}),
  });
  return { subscription: sub, box };
}

/** Refund one box to the wallet (M19/R25). Returns the paise; the ROUTE credits the wallet. */
export function adminRefundBox(subId, boxId, { reason = null, actor = 'admin' } = {}) {
  const f = findBox(subId, boxId);
  if (f.error) return f;
  const { sub, box } = f;
  if (box.stage === 'Refunded')
    return {
      error: { status: 409, code: 'ALREADY_REFUNDED', message: 'That box is already refunded.' },
    };
  if (box.stage === 'Delivered')
    return {
      error: {
        status: 409,
        code: 'ALREADY_DELIVERED',
        message: 'A delivered box cannot be refunded here — raise a complaint.',
      },
    };
  const per = perBoxPaise(sub.pricePaise, sub.settings);
  box.stage = 'Refunded';
  pushHistory(box, 'Refunded', reason, actor);
  save(sub);
  trackSub('box_refunded', sub, {
    box_number: box.boxNumber,
    amount_paise: per,
    ...(reason ? { reason } : {}),
  });
  return { subscription: sub, box, refundPaise: per };
}

/** Add a replacement box at the end of the run (M13/R25: "replace with the next box"). */
export function adminReplaceBox(subId, boxId, { reason = null, actor = 'admin' } = {}) {
  const f = findBox(subId, boxId);
  if (f.error) return f;
  const { sub } = f;
  const lastDate = sub.boxes.reduce(
    (max, b) => (b.deliveryDate > max ? b.deliveryDate : max),
    sub.boxes[0].deliveryDate,
  );
  const lastNo = sub.boxes.reduce((max, b) => Math.max(max, b.boxNumber), 0);
  const box = {
    ...newBox({
      boxNumber: lastNo + 1,
      deliveryDate: addDays(lastDate, sub.settings.cadenceDays ?? DEFAULTS.cadenceDays),
    }),
    replacesBoxId: boxId,
  };
  pushHistory(box, 'Scheduled', reason ? `replacement: ${reason}` : 'replacement', actor);
  sub.boxes.push(box);
  save(sub);
  trackSub('box_scheduled', sub, {
    box_number: box.boxNumber,
    delivery_date: box.deliveryDate,
    replacement: true,
    ...(reason ? { reason } : {}),
  });
  return { subscription: sub, box };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Box → delivery order (M13). On its delivery day a box becomes a normal Order so it joins the
// household's morning run and shows on the packing/delivery boards like anything else. The order
// itself (money + address) is built in lib/subscription-cycle.js — store.js owns orders, and
// importing it here would close the subscription-store→microgreens-admin-store→store.js chain into
// a cycle. These seams only PICK the due boxes and LINK the order back once it exists.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Pending boxes due on or before `today` that have no order yet (Active subscriptions only). */
export function boxesDueForOrder(today = todayIso()) {
  const due = [];
  for (const sub of subscriptions.values()) {
    if (sub.status !== 'Active') continue;
    for (const box of sub.boxes) {
      if (box.orderId) continue;
      if (!PENDING_STAGES.has(box.stage)) continue;
      if (box.deliveryDate > today) continue;
      due.push({ sub, box });
    }
  }
  return due.sort((a, b) => a.box.deliveryDate.localeCompare(b.box.deliveryDate));
}

/**
 * Link a generated order to its box and move the box onto the delivery run (OnWay). Idempotent: a
 * box that already carries an order is left exactly as it is, so a re-run creates no second order.
 */
export function attachBoxOrder(subId, boxId, orderId) {
  const f = findBox(subId, boxId);
  if (f.error) return f;
  const { sub, box } = f;
  if (box.orderId) return { subscription: sub, box, already: true };
  box.orderId = orderId;
  // No grower app yet, so a box usually jumps Scheduled→OnWay here; once the grower marks
  // Sown/Harvested earlier in the week, this is just the next forward step.
  if (canAdvanceTo(box.stage, 'OnWay')) box.stage = 'OnWay';
  pushHistory(box, box.stage, `order ${orderId} generated`, 'system');
  save(sub);
  trackSub('box_scheduled', sub, {
    box_number: box.boxNumber,
    delivery_date: box.deliveryDate,
    order_generated: true,
  });
  return { subscription: sub, box };
}

/**
 * Boxes due on `targetDate` that still need the "arrives tomorrow" nudge (M10), on Active
 * subscriptions. Dedupe is per box (`tomorrowReminded`), so the evening prompt goes out once.
 */
export function boxesForReminder(targetDate) {
  const out = [];
  for (const sub of subscriptions.values()) {
    if (sub.status !== 'Active') continue;
    for (const box of sub.boxes) {
      if (box.tomorrowReminded) continue;
      if (!PENDING_STAGES.has(box.stage)) continue;
      if (box.deliveryDate === targetDate) out.push({ sub, box });
    }
  }
  return out;
}

/** Record that the evening-before prompt for a box has gone out (M10). True the first time only. */
export function markBoxReminded(subId, boxId) {
  const sub = subscriptions.get(subId);
  const box = sub?.boxes.find((b) => b.id === boxId);
  if (!box || box.tomorrowReminded) return false;
  box.tomorrowReminded = true;
  save(sub);
  return true;
}

/**
 * Mark a box Delivered because its generated order was completed at the door (store.js fires this
 * through onOrderDelivered). Idempotent and silent on anything it cannot match.
 * @param {{id?:string, subscriptionId?:string, boxId?:string}} order
 */
export function markBoxDeliveredByOrder(order) {
  if (!order?.subscriptionId || !order?.boxId) return;
  const sub = subscriptions.get(order.subscriptionId);
  if (!sub) return;
  const box = sub.boxes.find((b) => b.id === order.boxId);
  if (!box || box.stage === 'Delivered') return;
  box.stage = 'Delivered';
  pushHistory(box, 'Delivered', `order ${order.id || ''} delivered`.trim(), 'delivery');
  save(sub);
  trackSub('box_delivered', sub, { box_number: box.boxNumber, delivery_date: box.deliveryDate });
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Grower / ops lists (M16–M18). The grower works from three lists: what to sow today, what to
// harvest and pack for tomorrow, and the label data. Until the grower-app login is live (blocked on
// the grower's phone number), these are served behind the admin so ops can run them by hand. No
// household PII is included — only pack, size, grams, order code and community (M15/R29).
// ─────────────────────────────────────────────────────────────────────────────────────────────

const SHELF_LIFE_DAYS = 7; // use-by = harvest/delivery day + this (M18; "best within 5–7 days")
const packSize = (planId, sizeKey) =>
  resolvedPack(planId)?.sizes.find((s) => s.key === sizeKey) || null;

/** Boxes to SOW on `day` — their delivery is growDays out and they are not yet sown (M16). */
export function growerSowingList(day = todayIso()) {
  const { growDays } = effectiveSettings();
  const out = [];
  for (const sub of subscriptions.values()) {
    if (sub.status !== 'Active') continue;
    for (const box of sub.boxes) {
      if (box.stage !== 'Scheduled') continue;
      if (addDays(box.deliveryDate, -(growDays ?? 8)) !== day) continue;
      out.push({
        subscriptionId: sub.id,
        boxId: box.id,
        boxNumber: box.boxNumber,
        packId: sub.planId,
        packName: sub.planName,
        sizeKey: sub.sizeKey,
        gramsTotal: packSize(sub.planId, sub.sizeKey)?.gramsPerWeek ?? null,
        community: sub.communityId,
        deliveryDate: box.deliveryDate,
      });
    }
  }
  return out.sort(
    (a, b) => a.packName.localeCompare(b.packName) || a.sizeKey.localeCompare(b.sizeKey),
  );
}

/** Boxes to HARVEST & PACK for delivery on `day` (default tomorrow): pack, size, grams, code (M17). */
export function growerHarvestList(day = addDays(todayIso(), 1)) {
  const out = [];
  for (const sub of subscriptions.values()) {
    if (sub.status !== 'Active') continue;
    for (const box of sub.boxes) {
      if (!PENDING_STAGES.has(box.stage)) continue;
      if (box.deliveryDate !== day) continue;
      const size = packSize(sub.planId, sub.sizeKey);
      out.push({
        subscriptionId: sub.id,
        boxId: box.id,
        boxNumber: box.boxNumber,
        packId: sub.planId,
        packName: sub.planName,
        sizeKey: sub.sizeKey,
        sizeLabel: size?.label || sub.sizeKey,
        gramsTotal: size?.gramsPerWeek ?? null,
        orderCode: box.orderId || null,
        community: sub.communityId,
        deliveryDate: box.deliveryDate,
        stage: box.stage,
      });
    }
  }
  return out.sort(
    (a, b) => a.packName.localeCompare(b.packName) || a.sizeKey.localeCompare(b.sizeKey),
  );
}

const ADDON_CUTOFF = '21:00'; // 9 PM IST — the cut-off to join today's microgreens delivery (M10/M11)

/**
 * R15/M11: may this household add vegetables with NO ₹200 minimum right now? True when the admin
 * add-on switch is on, a box is being delivered to them today, and it is still before the 9 PM
 * cut-off to ride along with that delivery. The order routes use this to waive the basket minimum.
 */
export function addOnWindowOpen(customerId, { today = todayIso(), now = Date.now() } = {}) {
  if (effectiveSettings().addOnNoMinimum === false) return false;
  if (now >= istInstantMs(today, ADDON_CUTOFF)) return false;
  for (const sub of subscriptions.values()) {
    if (sub.customerId !== customerId || sub.status !== 'Active') continue;
    if (sub.boxes.some((b) => PENDING_STAGES.has(b.stage) && b.deliveryDate === today)) return true;
  }
  return false;
}

/** Label data per box for delivery on `day` (default tomorrow): pack, size, harvest + use-by (M18). */
export function labelData(day = addDays(todayIso(), 1)) {
  return growerHarvestList(day).map((b) => ({
    orderCode: b.orderCode,
    packName: b.packName,
    sizeLabel: b.sizeLabel,
    gramsTotal: b.gramsTotal,
    community: b.community,
    harvestDate: day,
    useBy: addDays(day, SHELF_LIFE_DAYS),
    deliveryDate: day,
  }));
}

/**
 * Deliveries over a window (M15: "deliveries by date for the next 14 days"). Every box with a
 * delivery date in [from, to], PII-free — pack, size, grams, order code, community, stage — for the
 * grower's two-week view. Delivered boxes stay in so a past day reads as done, not empty.
 */
export function growerDeliveries({ from = todayIso(), to = addDays(todayIso(), 14) } = {}) {
  const out = [];
  for (const sub of subscriptions.values()) {
    if (sub.status === 'Cancelled' && sub.boxes.every((b) => !PENDING_STAGES.has(b.stage))) continue;
    for (const box of sub.boxes) {
      if (box.deliveryDate < from || box.deliveryDate > to) continue;
      if (box.stage === 'Skipped' || box.stage === 'Refunded') continue;
      const size = packSize(sub.planId, sub.sizeKey);
      out.push({
        subscriptionId: sub.id,
        boxId: box.id,
        boxNumber: box.boxNumber,
        packId: sub.planId,
        packName: sub.planName,
        sizeKey: sub.sizeKey,
        sizeLabel: size?.label || sub.sizeKey,
        gramsTotal: size?.gramsPerWeek ?? null,
        orderCode: box.orderId || null,
        community: sub.communityId,
        deliveryDate: box.deliveryDate,
        stage: box.stage,
        stageLabel: displayStage(box),
      });
    }
  }
  return out.sort((a, b) =>
    a.deliveryDate < b.deliveryDate
      ? -1
      : a.deliveryDate > b.deliveryDate
        ? 1
        : a.packName.localeCompare(b.packName),
  );
}

/**
 * New subscriptions for the grower feed (M15 / acceptance #7: "the grower's login shows a new
 * subscription within a minute of payment, with its sowing and delivery dates"). Active
 * subscriptions created on/after `since`, newest first, PII-free: pack, size, and the FIRST box's
 * sow + delivery dates. No household name, number, address, payment or price (R29 / acceptance #8).
 */
export function growerNewSubscriptions({ since = null, limit = 50 } = {}) {
  const { growDays } = effectiveSettings();
  const out = [];
  for (const sub of subscriptions.values()) {
    if (sub.status !== 'Active') continue;
    if (since && String(sub.createdAt) < String(since)) continue;
    const first = sub.boxes
      .filter((b) => b.stage === 'Scheduled' || PENDING_STAGES.has(b.stage))
      .sort((a, b) => (a.deliveryDate < b.deliveryDate ? -1 : 1))[0];
    const deliveryDate = first?.deliveryDate || sub.boxes[0]?.deliveryDate || null;
    out.push({
      subscriptionId: sub.id,
      packId: sub.planId,
      packName: sub.planName,
      sizeKey: sub.sizeKey,
      sizeLabel: packSize(sub.planId, sub.sizeKey)?.label || sub.sizeKey,
      community: sub.communityId,
      sowDate: deliveryDate ? addDays(deliveryDate, -(growDays ?? 8)) : null,
      deliveryDate,
      createdAt: sub.createdAt,
    });
  }
  return out
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
    .slice(0, limit);
}

/**
 * The grower flags a failed or late tray (M15 "Report a problem" / R24 / event
 * grower_problem_reported). It does NOT change the box stage or move money — the admin decides
 * (move by N days, or refund), exactly as R24 says. Here we record the flag on the box and emit the
 * event; the route raises the admin alert. Idempotent-ish: flagging again just updates the note.
 */
export function growerFlagProblem(subId, boxId, { note = null, actor = 'grower' } = {}) {
  const f = findBox(subId, boxId);
  if (f.error) return f;
  const { sub, box } = f;
  box.problem = { note: note || null, at: new Date().toISOString(), by: actor };
  pushHistory(box, box.stage, note ? `problem: ${note}` : 'problem reported', actor);
  save(sub);
  trackSub('grower_problem_reported', sub, {
    box_number: box.boxNumber,
    delivery_date: box.deliveryDate,
    boxes_affected: 1,
    ...(note ? { note } : {}),
  });
  return { subscription: sub, box };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Renewal & lapse (M9 / R12). A subscription is one month (four boxes). Near the end we remind the
// household; a renewal is a fresh payment that EXTENDS this same subscription with next month's
// boxes (never a new record). Un-renewed past the grace window, it lapses. The reminder MESSAGES
// and the renewal PAYMENT live outside this store (lib/subscription-cycle.js, lib/capture.js); here
// are the pure read and the two state transitions.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const GRACE_DAYS = 14; // not renewed within this many days of the last box → it lapses (R12)

/** The latest delivery date across a subscription's boxes. */
const lastDeliveryOf = (sub) =>
  sub.boxes.reduce(
    (m, b) => (b.deliveryDate > m ? b.deliveryDate : m),
    sub.boxes[0]?.deliveryDate || todayIso(),
  );

/**
 * Where a subscription sits in its renewal cycle as of `today` (pure):
 *  - 'due'     : inside the renewal window, boxes still being delivered — send the first reminder.
 *  - 'overdue' : the last box has come and it is still not renewed — last chance.
 *  - 'lapsing' : past the grace window with nothing left to deliver — it should lapse.
 *  - 'none'    : nothing to do (not active, or not yet in the window).
 */
export function renewalStatus(sub, today = todayIso()) {
  if (sub.status !== 'Active' || !sub.boxes.length) return { phase: 'none' };
  const lastDate = lastDeliveryOf(sub);
  const renewBy = renewByDate(lastDate, sub.settings);
  const lapseOn = addDays(lastDate, GRACE_DAYS);
  const pending = sub.boxes.some((b) => PENDING_STAGES.has(b.stage));
  let phase = 'none';
  if (!pending && today > lapseOn) phase = 'lapsing';
  else if (today >= renewBy) phase = pending ? 'due' : 'overdue';
  return { phase, lastDate, renewBy, lapseOn, pending };
}

/** Subscriptions that need a renewal reminder or a lapse right now — for the daily job. */
export function renewalCandidates(today = todayIso()) {
  const out = [];
  for (const sub of subscriptions.values()) {
    const st = renewalStatus(sub, today);
    if (st.phase !== 'none') out.push({ sub, ...st });
  }
  return out;
}

/** Record that a renewal reminder of this kind went out, so the daily job sends each one only once.
 * Returns true the first time a given key is seen (the caller then actually sends the message). */
export function markRenewReminded(subId, key) {
  const sub = subscriptions.get(subId);
  if (!sub) return false;
  sub.renewRemindedKeys ||= [];
  if (sub.renewRemindedKeys.includes(key)) return false;
  sub.renewRemindedKeys.push(key);
  save(sub);
  trackSub('renewal_reminded', sub, { phase: key });
  return true;
}

/** Lapse a subscription that was not renewed in time (R12). Idempotent. */
export function markLapsed(subId) {
  const sub = subscriptions.get(subId);
  if (!sub || sub.status === 'Lapsed') return { already: !!sub };
  sub.status = 'Lapsed';
  sub.lapsedAt = new Date().toISOString();
  save(sub);
  trackSub('subscription_lapsed', sub, { last_delivery_date: lastDeliveryOf(sub) });
  return { subscription: sub };
}

/**
 * Extend a subscription with next month's boxes once a renewal payment is captured
 * (lib/capture.js). Priced at today's rate for the size; boxes continue the weekly cadence but
 * never sooner than the greens can be grown (leadDays from today), so a late renewal simply starts
 * fresh rather than scheduling an impossible date. Resets the reminder flags for the new cycle.
 * Persist-first, like create/cancel.
 * @param {string} subId
 * @param {{ paidPaise?: number|null, paymentId?: string|null, today?: string }} [opts]
 */
export async function renewSubscription(
  subId,
  { paidPaise = null, paymentId = null, today = todayIso() } = {},
) {
  const sub = subscriptions.get(subId);
  if (!sub)
    return { error: { status: 404, code: 'NOT_FOUND', message: 'Subscription not found.' } };
  if (sub.status === 'Cancelled' || sub.status === 'Ended')
    return { error: { status: 409, code: 'ENDED', message: 'This subscription has ended.' } };
  const plan = resolvedPack(sub.planId);
  const size = plan?.sizes.find((s) => s.key === sub.sizeKey);
  const pricePaise = size?.pricePaise ?? sub.pricePaise;
  const { cadenceDays, leadDays, boxesTotal } = { ...DEFAULTS, ...sub.settings };
  const lastDate = lastDeliveryOf(sub);
  const continuity = addDays(lastDate, cadenceDays);
  const grown = addDays(today, leadDays);
  const start = continuity >= grown ? continuity : grown;
  const lastNo = sub.boxes.reduce((m, b) => Math.max(m, b.boxNumber), 0);
  const fresh = Array.from({ length: boxesTotal }, (_, i) =>
    newBox({
      boxNumber: lastNo + 1 + i,
      deliveryDate: shiftToDeliveryDay(addDays(start, i * cadenceDays), sub.settings),
    }),
  );
  const next = {
    ...sub,
    boxes: [...sub.boxes, ...fresh],
    status: 'Active',
    pricePaise,
    paidPaise: (sub.paidPaise || 0) + (paidPaise ?? pricePaise),
    lastPaymentId: paymentId,
    renewedAt: new Date().toISOString(),
    renewCount: (sub.renewCount || 0) + 1,
    renewRemindedKeys: [],
  };
  try {
    await saveDurable(next);
  } catch {
    return {
      error: {
        status: 503,
        code: 'PERSIST_FAILED',
        message: 'We could not renew your subscription just now — please try again.',
      },
    };
  }
  subscriptions.set(sub.id, next);
  trackSub('subscription_renewed', next, {
    amount_paise: paidPaise ?? pricePaise,
    boxes_added: fresh.length,
    cycle: next.renewCount,
  });
  return { subscription: next };
}

/**
 * The microgreens ops dashboard (M21), computed from what is in memory now — no dependency on the
 * (optionally-disabled) events table. Honest about what needs engines not yet built: renewalRate
 * and complaintsPer100 are null until renewal (M9) and the box→order/complaint link (M13) exist.
 */
export function adminDashboard({ today = todayIso(), horizonDays = 14 } = {}) {
  const subs = [...subscriptions.values()];
  const active = subs.filter((s) => s.status === 'Active');
  const tally = (arr, key) =>
    arr.reduce((m, x) => {
      const k = x[key] || '—';
      m[k] = (m[k] || 0) + 1;
      return m;
    }, {});

  const statusCounts = tally(subs, 'status');
  const byCommunity = tally(active, 'communityId');
  const byPack = tally(active, 'planName');
  const bySize = tally(active, 'sizeKey');

  // Boxes due per day for the next `horizonDays` (pending only).
  const boxesDue = {};
  const stageCounts = {};
  const skipReasons = {};
  for (const s of subs) {
    for (const b of s.boxes) {
      stageCounts[b.stage] = (stageCounts[b.stage] || 0) + 1;
      if (
        PENDING_STAGES.has(b.stage) &&
        b.deliveryDate >= today &&
        daysBetween(today, b.deliveryDate) < horizonDays
      ) {
        boxesDue[b.deliveryDate] = (boxesDue[b.deliveryDate] || 0) + 1;
      }
      if (b.stage === 'Skipped') {
        const r = (b.history || []).find((h) => h.stage === 'Skipped')?.reason || 'not_given';
        skipReasons[r] = (skipReasons[r] || 0) + 1;
      }
    }
  }
  const cancelReasons = subs
    .filter((s) => s.status === 'Cancelled')
    .reduce((m, s) => {
      const k = s.cancelReason || 'not_given';
      m[k] = (m[k] || 0) + 1;
      return m;
    }, {});

  // Renewal rate (R12/M21): of the subscriptions that have faced the month-1 renewal decision —
  // renewed at least once, lapsed, or now overdue in their first cycle — the share that renewed.
  // Null until at least one subscription has reached that decision, so a fresh dashboard shows "—"
  // rather than a misleading 0%.
  const renewed = subs.filter((s) => (s.renewCount || 0) > 0).length;
  const lapsed = subs.filter((s) => s.status === 'Lapsed').length;
  const overdue = subs.filter(
    (s) =>
      (s.renewCount || 0) === 0 &&
      s.status !== 'Lapsed' &&
      renewalStatus(s, today).phase === 'overdue',
  ).length;
  const renewalEligible = renewed + lapsed + overdue;

  const capacity = capacityState(today);
  return {
    generatedAt: new Date().toISOString(),
    totals: {
      subscriptions: subs.length,
      active: active.length,
      monthlyValuePaise: active.reduce((sum, s) => sum + (s.pricePaise || 0), 0),
      boxesDueNext14: Object.values(boxesDue).reduce((a, b) => a + b, 0),
      waitlist: waitlistCount(),
    },
    capacity, // R20: active/newToday against the caps, and whether new subs are open
    waitlist: listWaitlist(),
    statusCounts,
    byCommunity,
    byPack,
    bySize,
    boxesDue: Object.entries(boxesDue)
      .sort()
      .map(([date, count]) => ({ date, count })),
    stageCounts,
    skipReasons,
    cancelReasons,
    renewalRate: renewalEligible > 0 ? renewed / renewalEligible : null, // R12/M21
    renewalCounts: { renewed, lapsed, overdue, eligible: renewalEligible }, // behind renewalRate
    complaintsPer100: null, // needs the box→order/complaint join (M13) — follow-up
    addOnShare: null, // share of delivery days with a veg add-on — needs the orders join (follow-up)
  };
}

/**
 * Record the household's first-box rating (M14: two-tap "loved" / "not_great"), persist, emit (M20).
 * @param {string} sid
 * @param {string} customerId
 * @param {{ rating?: 'loved'|'not_great', comment?: string|null }} [input]
 */
export function recordFeedback(sid, customerId, input = {}) {
  const { rating, comment = null } = input;
  const o = own(sid, customerId);
  if (o.error) return o;
  const sub = o.sub;
  if (rating !== 'loved' && rating !== 'not_great')
    return { error: { status: 422, code: 'BAD_RATING', message: 'Tell us how the greens were.' } };
  sub.feedback = { rating, comment: comment || null, at: new Date().toISOString() };
  save(sub);
  trackSub('first_box_rating', sub, { rating, has_comment: !!comment });
  return { subscription: sub };
}

/** The customer-facing shape of a subscription (M7). */
export function view(sub) {
  const plan = PACK_BY_ID[sub.planId];
  const renewal = renewalStatus(sub);
  return {
    id: sub.id,
    planId: sub.planId,
    planName: sub.planName,
    sizeKey: sub.sizeKey,
    status: sub.status,
    pricePaise: sub.pricePaise,
    taxRatePct: sub.taxRatePct,
    boxesTotal: sub.boxesTotal,
    boxesLeft: boxesLeft(sub),
    nextDeliveryDate: nextDelivery(sub),
    // Renewal (M9): the app shows a "Renew" prompt once this is true, with the by-when date.
    renewable: renewal.phase === 'due' || renewal.phase === 'overdue',
    renewByDate: renewal.renewBy || null,
    skipsUsed: sub.skipsUsed,
    pausedAt: sub.pausedAt,
    // M14: the first-box rating, once given — the app shows the two-tap check until this is set.
    feedback: sub.feedback ? { rating: sub.feedback.rating, at: sub.feedback.at } : null,
    boxes: sub.boxes.map((b) => ({
      boxNumber: b.boxNumber,
      deliveryDate: b.deliveryDate,
      stage: b.stage,
      stageLabel: displayStage(b),
      orderId: b.orderId,
    })),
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
export function _reset() {
  subscriptions.clear();
  waitlist.clear();
}
