/**
 * The box → order cycle (M13). Each subscription box becomes a normal delivery Order on its
 * delivery day, so a paid microgreens box joins the household's morning run and appears on the
 * packing and delivery boards exactly like any other order — nothing downstream is bespoke.
 *
 * The month was already captured upfront at enrolment (lib/capture.js), so the generated order
 * COLLECTS NOTHING: the box is a custom (non-catalogue) line at its per-box value, fully discounted
 * as "paid with your subscription" so the total nets to ₹0 — prepaid, no COD at the door, and no
 * second count in revenue.
 *
 * Idempotent two ways: a box that already has an orderId is skipped (attachBoxOrder guards it too),
 * and the daily scheduler (index.js) writes an OpsRecord before the run so a restart cannot
 * re-trigger the day. Safe to call by hand (admin "run the cycle now") or on the timer.
 */
import { createOrder, nextOrderNumber } from '../store.js';
import { getCustomer, defaultAddress, listNotifications } from '../customer-store.js';
import {
  boxesDueForOrder,
  attachBoxOrder,
  renewalCandidates,
  markRenewReminded,
  markLapsed,
  boxesForReminder,
  markBoxReminded,
} from '../subscription-store.js';
import { resolvedPack, effectiveSettings } from '../microgreens-admin-store.js';
import { perBoxPaise, addDays } from './subscription-math.js';
import { priceBreakdown } from './charges.js';
import { todayISO } from './dates.js';
import { isLeader } from './leader.js';
import { reportError } from './sentry.js';
import { emitNotification } from './notify.js';
import { trackSub } from './subscription-events.js';
import {
  MG_QUIET,
  MG_DAILY_CAP,
  EVENING_WINDOW,
  MORNING_WINDOW,
  istClock,
  inWindow,
} from './microgreens-send-window.js';
import { inQuietHours } from './reminders.js';

/** The delivery window a microgreens box rides on — the dawn run (R15: no delivery fee, no minimum). */
const BOX_WINDOW = 'MORNING';

/**
 * How many subscription notifications a household has already had today (IST) — the R26 daily cap is
 * measured against the in-app feed, so it survives a restart and counts transactional notes
 * (started / renewed / updated) as well as the cycle's own nudges. Read fresh each time so two
 * nudges in one run to the same household (e.g. a household with two subscriptions) still obey it.
 */
const MG_NOTIFICATION_TYPES = new Set([
  'MICROGREENS_BOX_TOMORROW',
  'SUBSCRIPTION_RENEWAL_DUE',
  'SUBSCRIPTION_LAPSED',
  'SUBSCRIPTION_STARTED',
  'SUBSCRIPTION_RENEWED',
  'SUBSCRIPTION_UPDATED',
]);
function subPushesToday(customerId, today) {
  return listNotifications(customerId, { limit: 100 }).reduce(
    (n, x) =>
      n +
      (MG_NOTIFICATION_TYPES.has(x.type) && todayISO(Date.parse(x.createdAt)) === today ? 1 : 0),
    0,
  );
}
const atCap = (customerId, today) => subPushesToday(customerId, today) >= MG_DAILY_CAP;

/** A ₹0 bill: the box line at its value, a full "paid with your subscription" discount, no fee/tax. */
const prepaidBill = (perPaise) =>
  priceBreakdown({
    subtotalPaise: perPaise,
    discountPaise: perPaise,
    deliveryChargePaise: 0,
    charges: [],
    tax: {},
  });

/** "Daily Wellness — Couple (200g)" for the one line the delivery person and packer read. */
function boxLineName(sub) {
  const size = resolvedPack(sub.planId)?.sizes?.find((s) => s.key === sub.sizeKey);
  const label = size?.label || sub.sizeKey;
  const grams = size?.gramsPerWeek ? ` (${size.gramsPerWeek}g)` : '';
  return `${sub.planName} — ${label}${grams}`;
}

/**
 * Turn every box due on or before `today` into a prepaid delivery order, and link it back to the
 * box (which moves to "On its way"). Safe to call repeatedly — a box with an order is skipped.
 * @param {{ today?: string }} [opts]
 * @returns {Promise<{ created: number, skipped: number, orders: string[] }>}
 */
export async function generateDueBoxOrders({ today = todayISO() } = {}) {
  const due = boxesDueForOrder(today);
  /** @type {string[]} */
  const orders = [];
  let skipped = 0;
  for (const { sub, box } of due) {
    const cust = getCustomer(sub.customerId);
    const per = perBoxPaise(sub.pricePaise, sub.settings);
    const orderNumber = await nextOrderNumber();
    const order = createOrder({
      orderNumber,
      customerId: sub.customerId,
      customerName: cust?.name || 'Customer',
      mobile: cust?.mobile,
      communityId: sub.communityId,
      address: sub.address || defaultAddress(sub.customerId) || undefined,
      deliveryDate: box.deliveryDate,
      window: BOX_WINDOW,
      lines: [
        {
          custom: true,
          name: boxLineName(sub),
          quantity: 1,
          pricePaise: per,
          note: 'Prepaid with your microgreens subscription',
        },
      ],
      couponDiscountPaise: per,
      deliveryChargePaise: 0,
      bill: prepaidBill(per),
      paymentMethod: 'PREPAID',
      walletAppliedPaise: 0,
      gatewayAmountPaise: 0,
      status: 'CONFIRMED',
      subscriptionId: sub.id,
      boxId: box.id,
      boxNumber: box.boxNumber,
    });
    const link = attachBoxOrder(sub.id, box.id, order.id);
    if (link.error || link.already) {
      skipped += 1;
      continue;
    }
    orders.push(order.id);
  }
  return { created: orders.length, skipped, orders };
}

/**
 * Renewal reminders and lapse (M9 / R12). Once a subscription is inside its renewal window, nudge
 * the household (in-app); the day the last box has gone, a last-chance nudge; past the grace window
 * with nothing left to deliver, it lapses. Each reminder goes out at most once (the store dedupes),
 * and lapsing is idempotent, so this is safe to run as often as the timer fires.
 *
 * In-app only for now — a renewal WhatsApp template is a dormant follow-up (the owner approves WA
 * templates), exactly as the other lifecycle WAs stay dark until their template exists.
 *
 * Timing (R12/R26): the reminder and the lapse notice go out mid-morning (MORNING_WINDOW), never in
 * quiet hours, and only while the household is under the daily cap. Each is held — not consumed — on
 * ticks outside its window, so the per-date dedupe still lets it send once at a civil hour rather
 * than burning it at midnight. `enforceWindow:false` lets the admin "run cycle now" button send
 * outside the window for recovery; quiet hours and the cap still bind it.
 * @param {{ today?: string, now?: number, enforceWindow?: boolean }} [opts]
 * @returns {{ reminded: number, lapsed: number }}
 */
export function runRenewals({ now = Date.now(), today = todayISO(now), enforceWindow = true } = {}) {
  const clock = istClock(now);
  if (inQuietHours(clock, MG_QUIET)) return { reminded: 0, lapsed: 0 };
  if (enforceWindow && !inWindow(clock, MORNING_WINDOW)) return { reminded: 0, lapsed: 0 };
  let reminded = 0;
  let lapsed = 0;
  for (const { sub, phase } of renewalCandidates(today)) {
    // R26 cap checked BEFORE the dedupe mark, so a capped nudge is held (retried next tick), not lost.
    if (atCap(sub.customerId, today)) continue;
    if (phase === 'lapsing') {
      const r = markLapsed(sub.id);
      if (r.subscription) {
        emitNotification(sub.customerId, {
          type: 'SUBSCRIPTION_LAPSED',
          title: 'Your microgreens subscription has ended',
          body: "It wasn't renewed in time. You can start a fresh one whenever you like.",
          data: { subscriptionId: sub.id },
        });
        lapsed += 1;
      }
      continue;
    }
    const key = phase === 'overdue' ? 'last' : 'open';
    if (markRenewReminded(sub.id, key)) {
      emitNotification(sub.customerId, {
        type: 'SUBSCRIPTION_RENEWAL_DUE',
        title:
          key === 'last'
            ? 'Last chance to renew your microgreens'
            : 'Renew your weekly microgreens',
        body: 'Tap to set up next month so your boxes keep coming.',
        data: { subscriptionId: sub.id },
      });
      reminded += 1;
    }
  }
  return { reminded, lapsed };
}

/**
 * The evening-before prompt (M10). The day before a box is delivered, nudge the household — and,
 * when the owner's add-on switch is on (M11/R15), invite them to add vegetables to that same
 * delivery with no ₹200 minimum. The notification deep-links to the basket (the client opens it and
 * waives the minimum for that delivery day); it goes out once per box (the store dedupes).
 *
 * Timing (M10/R26): it fires the EVENING before (EVENING_WINDOW), not at the midnight tick that
 * first sees "tomorrow" — late enough to read right, early enough that the add-on beats the 9 PM
 * basket cut-off. Never in quiet hours, and only under the daily cap. The window is checked each
 * tick and the box is left unmarked until it opens, so the prompt still sends exactly once.
 * `enforceWindow:false` is the admin "run cycle now" recovery path; quiet hours and the cap still bind.
 * @param {{ today?: string, now?: number, enforceWindow?: boolean }} [opts]
 * @returns {{ reminded: number }}
 */
export function remindTomorrowBoxes({
  now = Date.now(),
  today = todayISO(now),
  enforceWindow = true,
} = {}) {
  const clock = istClock(now);
  if (inQuietHours(clock, MG_QUIET)) return { reminded: 0 };
  if (enforceWindow && !inWindow(clock, EVENING_WINDOW)) return { reminded: 0 };
  const target = addDays(today, 1);
  const addOn = effectiveSettings().addOnNoMinimum !== false;
  let reminded = 0;
  for (const { sub, box } of boxesForReminder(target)) {
    // R26 cap checked BEFORE the dedupe mark, so a capped prompt is held (retried next tick), not lost.
    if (atCap(sub.customerId, today)) continue;
    if (!markBoxReminded(sub.id, box.id)) continue;
    emitNotification(sub.customerId, {
      type: 'MICROGREENS_BOX_TOMORROW',
      title: 'Your microgreens arrive tomorrow',
      body: addOn
        ? 'Add vegetables to the same delivery — no ₹200 minimum today.'
        : 'Keep an eye out for your box in the morning.',
      data: {
        subscriptionId: sub.id,
        boxId: box.id,
        deliveryDate: box.deliveryDate,
        addOnNoMinimum: addOn,
      },
    });
    // M20: record that the add-on prompt went out, so M21 can measure the add-on funnel
    // (prompts sent → delivery days with a vegetable order added).
    trackSub('addon_prompt_sent', sub, {
      box_number: box.boxNumber,
      delivery_date: box.deliveryDate,
    });
    reminded += 1;
  }
  return { reminded };
}

let cycleTimer = null;
/**
 * Run the box→order cycle AND the renewal reminders/lapse on the leader instance, hourly, so a
 * box's delivery order exists well before the morning cut-off and renewal nudges go out promptly.
 * Both are idempotent, so running often is harmless (and robust: anything missed on one tick is
 * picked up on the next). Mirrors startDeletionSweep. A no-op once already started.
 * @param {number} [everyMs]
 */
export function startSubscriptionCycle(everyMs = 60 * 60e3) {
  if (cycleTimer) return cycleTimer;
  const run = async () => {
    if (!isLeader()) return;
    try {
      await generateDueBoxOrders({});
      runRenewals({});
      remindTomorrowBoxes({});
    } catch (e) {
      reportError(e, { scope: 'microgreens', what: 'box-cycle' });
    }
  };
  setTimeout(run, 90e3).unref?.();
  cycleTimer = setInterval(run, everyMs);
  cycleTimer.unref?.();
  return cycleTimer;
}
