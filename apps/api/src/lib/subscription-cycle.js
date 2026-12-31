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
import { getCustomer, defaultAddress } from '../customer-store.js';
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

/** The delivery window a microgreens box rides on — the dawn run (R15: no delivery fee, no minimum). */
const BOX_WINDOW = 'MORNING';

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
 * @param {{ today?: string }} [opts]
 * @returns {{ reminded: number, lapsed: number }}
 */
export function runRenewals({ today = todayISO() } = {}) {
  let reminded = 0;
  let lapsed = 0;
  for (const { sub, phase } of renewalCandidates(today)) {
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
 * @param {{ today?: string }} [opts]
 * @returns {{ reminded: number }}
 */
export function remindTomorrowBoxes({ today = todayISO() } = {}) {
  const target = addDays(today, 1);
  const addOn = effectiveSettings().addOnNoMinimum !== false;
  let reminded = 0;
  for (const { sub, box } of boxesForReminder(target)) {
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
