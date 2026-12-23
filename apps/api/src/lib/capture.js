/**
 * Turning a gateway payment into a confirmed order — the ONE place that does it.
 *
 * Two callers now reach this: the app's /payments/verify (fast, the customer is watching) and
 * Razorpay's webhook (slow, authoritative, arrives even when the app is gone). They must agree,
 * because whichever lands second has to be a no-op rather than a second confirmation or a second
 * refund.
 *
 * Idempotency is anchored on `payment.status`: once CAPTURED, every later call — retry, webhook
 * replay, double tap — returns `already` and changes nothing.
 */
import { getOrder, patchOrder, applyOrderAddition, getCommunity, bookedIndex } from '../store.js';
import { track } from './events.js';
import { generateWindows } from './windows.js';
import { todayISO } from './dates.js';
import { razorpayEnabled } from './razorpay.js';
import { emitNotification, COPY } from './notify.js';
import { waOrderPlaced, waSubscriptionStarted } from './notify-whatsapp.js';
import { trackOrderPlaced } from './growth.js';
import {
  getCustomer,
  getPayment,
  getWallet,
  ledgerPush,
  paymentByRazorpayOrderId,
  savePayment,
  redeemCoupon,
} from '../customer-store.js';
import { createSubscription, renewSubscription, changeSize } from '../subscription-store.js';
import { trackSub } from './subscription-events.js';

/**
 * @param {{ paymentId?: string, razorpayOrderId?: string, razorpayPaymentId?: string,
 *           source?: 'client'|'webhook'|'reconcile', amountPaise?: number|string, currency?: string }} args
 * @returns {Promise<{ outcome: 'already'|'captured'|'orphaned'|'unknown'|'mismatch',
 *                     payment?: any, order?: any, subscription?: any, expectedPaise?: string,
 *                     gotPaise?: string, reason?: string }>}
 */
export async function capturePayment({
  paymentId,
  razorpayOrderId,
  razorpayPaymentId,
  source = 'client',
  amountPaise,
  currency,
}) {
  // The webhook never sees our internal payment id — it only knows Razorpay's order id, so the
  // lookup has to work from either end.
  const pay = paymentId ? getPayment(paymentId) : paymentByRazorpayOrderId(razorpayOrderId);
  if (!pay) return { outcome: 'unknown' };
  if (pay.status === 'CAPTURED') return { outcome: 'already', payment: pay };

  // What the gateway says it took must match what we asked for. Nothing compared these before, so a
  // partial capture, a currency mismatch, or an order created with partial_payment would have
  // confirmed the order in full and credited a top-up that was never funded. Only the webhook knows
  // the real figure (the client leg has only a signature), so this runs when a caller supplies one.
  // Security pentest 21 Nov 2026 (W12): the webhook is the one caller whose amount comes straight
  // from the gateway's event, so an event without one (malformed, or a future payload shape) used to
  // skip the comparison and credit in full. On that path a missing amount is a mismatch, not a pass.
  // The client /verify leg is unaffected: it re-fetches the payment from the gateway itself.
  if (source === 'webhook' && amountPaise == null)
    return {
      outcome: 'mismatch',
      payment: pay,
      expectedPaise: String(pay.amountPaise),
      gotPaise: 'no-amount',
    };
  if (amountPaise != null && Number(amountPaise) !== Number(pay.amountPaise))
    return {
      outcome: 'mismatch',
      payment: pay,
      expectedPaise: String(pay.amountPaise),
      gotPaise: String(amountPaise),
    };
  if (currency && String(currency).toUpperCase() !== 'INR')
    return {
      outcome: 'mismatch',
      payment: pay,
      expectedPaise: String(pay.amountPaise),
      gotPaise: `${currency}`,
    };

  // With a live gateway, a capture MUST carry the gateway's own payment id. Inventing one
  // (`pay_rzp_<timestamp>`) made a mock credit indistinguishable from a real payment in the
  // permanent record — there are 14 such rows from the test period, and at reconciliation time
  // they look exactly like money that arrived. The fallback stays for the offline mock only.
  if (razorpayEnabled && !razorpayPaymentId && !pay.razorpayPaymentId)
    return {
      outcome: 'mismatch',
      payment: pay,
      expectedPaise: String(pay.amountPaise),
      gotPaise: 'no-gateway-payment-id',
    };
  // Security pentest 21 Nov 2026 (W13): this used to be set BEFORE the payment-id check above, so a
  // signed-but-malformed event (no payment id) left the in-memory intent CAPTURED with nothing
  // credited — and the real capture that followed was ignored as "already". Only after every
  // check has passed does the intent become CAPTURED.
  pay.status = 'CAPTURED';
  pay.razorpayPaymentId = razorpayPaymentId || pay.razorpayPaymentId || `pay_rzp_${Date.now()}`;
  pay.capturedVia = source;

  if (pay.purpose === 'TOPUP') {
    savePayment(pay);
    ledgerPush(
      pay.customerId,
      'CREDIT',
      pay.amountPaise,
      'TOPUP',
      pay.razorpayPaymentId,
      'Wallet top-up',
    );
    return { outcome: 'captured', payment: pay };
  }

  // Microgreens subscription (routes/subscriptions.js). The subscription is created HERE, once the
  // first month is paid — never at enrol — so an abandoned payment creates nothing (spec M6/R11).
  // The enrolment details rode on the payment intent's `meta`.
  if (pay.purpose === 'SUBSCRIPTION') {
    const meta = pay.meta || {};
    // Three shapes of subscription payment, decided by what rode on the intent's meta:
    //  - changeSizeSubscriptionId: a size UPGRADE — apply the new size now the difference is paid (R7)
    //  - renewSubscriptionId: a renewal — EXTEND the subscription with next month's boxes (M9)
    //  - planId: a first enrolment — CREATE the subscription
    // Nothing commits until the money is captured here (spec M6/R11).
    const changeSizeId = meta.changeSizeSubscriptionId || null;
    const renewId = meta.renewSubscriptionId || null;
    const r = changeSizeId
      ? changeSize(changeSizeId, pay.customerId, meta.sizeKey)
      : renewId
        ? await renewSubscription(renewId, { paidPaise: pay.amountPaise, paymentId: pay.id })
        : meta.planId
          ? await createSubscription({
              customerId: pay.customerId,
              planId: meta.planId,
              sizeKey: meta.sizeKey,
              communityId: meta.communityId || null,
              paymentId: pay.id,
              paidPaise: pay.amountPaise,
            })
          : { error: { code: 'ENROLMENT_LOST' } };
    // Could not turn the money into a subscription — the pack went off sale between enrol and
    // payment, or the intent's details were lost to a restart before capture. Never keep it: hand
    // the full amount back to the wallet, visibly, exactly as an orphaned order payment does.
    if (r.error) {
      pay.orphan = true;
      pay.orphanReason = r.error.code || 'SUBSCRIPTION_FAILED';
      savePayment(pay);
      ledgerPush(
        pay.customerId,
        'CREDIT',
        pay.amountPaise,
        'REFUND',
        `subscription:${pay.id}`,
        'Your microgreens payment could not start the subscription — returned to your wallet',
        { idempotencyKey: `orphan:${pay.id}` },
      );
      return { outcome: 'orphaned', payment: pay };
    }
    const sub = r.subscription;
    pay.subscriptionId = sub.id;
    savePayment(pay);
    if (changeSizeId) {
      // The store (changeSize) already emitted `pack_changed`; just confirm the new, larger boxes.
      emitNotification(pay.customerId, {
        type: 'SUBSCRIPTION_UPDATED',
        title: 'Your box size is updated',
        body: 'The new size starts from your next box outside the notice window.',
        data: { subscriptionId: sub.id },
      });
    } else if (renewId) {
      // Renewal: the next month's boxes are already on the subscription. renewSubscription emitted
      // the `subscription_renewed` event itself, so only the household confirmation is left here.
      const nextDate = sub.boxes?.find((b) => b.orderId == null)?.deliveryDate || null;
      emitNotification(pay.customerId, {
        type: 'SUBSCRIPTION_RENEWED',
        title: 'Your microgreens are renewed',
        body: nextDate
          ? `Another month is set. Next box on ${nextDate}.`
          : 'Another month of weekly microgreens is set.',
        data: { subscriptionId: sub.id },
      });
    } else {
      emitNotification(pay.customerId, {
        type: 'SUBSCRIPTION_STARTED',
        title: 'Your weekly microgreens are set',
        body: sub.boxes?.[0]?.deliveryDate
          ? `First box on ${sub.boxes[0].deliveryDate}. We'll harvest it the night before.`
          : 'Your weekly microgreens subscription is active.',
        data: { subscriptionId: sub.id },
      });
      waSubscriptionStarted(sub, getCustomer(pay.customerId));
      // M20 / Part 4: a subscription began — order source + amount paid. Lets the dashboard count
      // growth and which channel brought the subscriber.
      trackSub('subscription_started', sub, {
        amount_paise: pay.amountPaise,
        order_source: pay.meta?.source || 'app',
        first_delivery_date: sub.boxes?.[0]?.deliveryDate || null,
      });
      // R16: redeem the subscription coupon now the first month is paid — once, since this branch
      // only runs on the first (idempotent) capture of a new enrolment.
      if (meta.couponCode) redeemCoupon(pay.customerId, meta.couponCode);
    }
    return { outcome: 'captured', payment: pay, subscription: sub };
  }

  // Payment for items ADDED to an already-confirmed order (the edit-window top-up). Apply the lines
  // that were stashed on the order when the add was requested, and tell the customer.
  if (pay.purpose === 'ORDER_ADDITION') {
    const ord = getOrder(pay.orderId);
    const pend = ord?.pendingAddition;
    // Review #7 (21 Nov 2026): the add-items route checks the cut-off when the customer ASKS, but
    // the lines attach here, when the money lands — and a payment sheet left open across the
    // cut-off, or a late webhook, attached items to an order whose produce was already being
    // bought. The cut-off is re-checked at the moment of attaching, and a late payment is treated
    // like every other one this branch cannot apply: returned to the wallet, visibly.
    const lateForCutoff = !!ord && !orderWindowOpen(ord);
    // The money only buys items if the order can still take them AND this is the addition it is
    // waiting for. Otherwise — the order was cancelled or has moved on to packing while the payment
    // sheet was open, or a later add request replaced this one — it used to be captured, nothing
    // was added, and nothing came back. Same rule as a late payment for the order itself: record it
    // as orphaned and return the full amount to the wallet, visibly.
    if (!ord || ord.status !== 'CONFIRMED' || !pend || pend.paymentId !== pay.id || lateForCutoff) {
      pay.orphan = true;
      // Kept beside the flag so a second /verify for the same payment (the webhook usually gets
      // here first) can give the customer the same reason the first answer did.
      if (lateForCutoff) pay.orphanReason = 'ORDER_CUTOFF_PASSED';
      savePayment(pay);
      const ref = ord?.orderNumber || pay.orderId;
      ledgerPush(
        pay.customerId,
        'CREDIT',
        pay.amountPaise,
        'REFUND',
        `${ref}:addition:${pay.id}`,
        lateForCutoff
          ? `Payment for items added to ${ref} arrived after the order closed — returned to wallet`
          : `Payment for items added to ${ref} could not be applied — returned to wallet`,
      );
      return {
        outcome: 'orphaned',
        payment: pay,
        order: ord,
        ...(lateForCutoff ? { reason: 'ORDER_CUTOFF_PASSED' } : {}),
      };
    }
    savePayment(pay);
    const updated = applyOrderAddition(pay.orderId, pend.lineInputs, {
      gatewayPaid: pay.amountPaise,
    });
    if (updated)
      track(
        'order_edited',
        {
          order_id: updated.id,
          change: 'ADD',
          items: pend.lineInputs.length,
          delta: Number(pay.amountPaise),
          paid_online: true,
        },
        { customerId: updated.customerId || null },
      );
    if (updated?.customerId)
      emitNotification(updated.customerId, {
        type: 'ORDER_UPDATED',
        title: 'Items added to your order',
        body: `We added ${pend.lineInputs.length} item(s) to ${updated.orderNumber}.`,
        data: { orderId: updated.id, orderNumber: updated.orderNumber, action: 'track' },
      });
    return { outcome: 'captured', payment: pay, order: updated };
  }

  const current = getOrder(pay.orderId);
  if (current && current.status !== 'PENDING_PAYMENT') {
    // Money for an order that is no longer waiting for it — cancelled, or already failed, while the
    // checkout sheet was still open. Never swallow it: record the capture as orphaned and hand the
    // full amount back as wallet credit, visibly, so nothing is lost and ops can see it.
    pay.orphan = true;
    savePayment(pay);
    ledgerPush(
      pay.customerId,
      'CREDIT',
      pay.amountPaise,
      'REFUND',
      `${current.orderNumber}:gateway`,
      `Payment received after ${current.orderNumber} was ${String(current.status).toLowerCase().replace('_', ' ')} — returned to wallet`,
      // One credit per captured payment: two late payments of the same amount on one order are two
      // movements, and must not be mistaken for a repeat of the first.
      { idempotencyKey: `orphan:${pay.id}` },
    );
    return { outcome: 'orphaned', payment: pay, order: current };
  }

  savePayment(pay);
  const wasPending = current?.status === 'PENDING_PAYMENT';
  const updated = patchOrder(pay.orderId, (ord) => {
    if (ord.status === 'PENDING_PAYMENT') {
      ord.status = 'CONFIRMED';
      ord.timeline.push({ status: 'CONFIRMED', at: new Date().toISOString() });
    }
  });
  // A prepaid order just became confirmed by this payment — tell the customer it's placed.
  if (wasPending && updated?.status === 'CONFIRMED' && updated.customerId) {
    const placed = COPY.ORDER_PLACED(updated);
    emitNotification(updated.customerId, {
      type: 'ORDER_PLACED',
      title: placed.title,
      body: placed.body,
      data: { orderId: updated.id, orderNumber: updated.orderNumber, action: 'track' },
    });
    waOrderPlaced(updated, getCustomer(updated.customerId));
    trackOrderPlaced(updated);
  }
  return { outcome: 'captured', payment: pay, order: updated };
}

/**
 * Is this order's delivery window still taking changes? The same test the add-items route makes
 * (generateWindows → isOpen), so the two cannot disagree about when the cut-off is.
 */
function orderWindowOpen(order) {
  const community = getCommunity(order.address?.communityId);
  if (!community) return false;
  const win = generateWindows(community, todayISO(), bookedIndex(community.id)).find(
    (w) => w.date === order.deliveryDate && w.window === order.window,
  );
  return !!win?.isOpen;
}

/** The wallet balance after a capture, for the caller that wants to echo it back. */
export const walletBalanceOf = (customerId) => getWallet(customerId).balancePaise;
