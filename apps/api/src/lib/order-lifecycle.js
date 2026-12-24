/**
 * The ONE way an order becomes CANCELLED, and the ONE way its wallet money comes back.
 *
 * Before this, three different code paths cancelled orders (customer cancel, admin cancel-decision,
 * admin status PATCH/advance) and two of them refunded while one didn't — so an admin "Cancelled"
 * from the board stranded the customer's wallet money with no way to get it back, and a
 * PAYMENT_FAILED → CONFIRMED → cancel sequence refunded the same money twice. Every path now goes
 * through cancelOrder(), and refunds are idempotent: the amount already returned for an order is
 * read from the customer's persisted wallet ledger, so a second refund (double click, retried
 * request, or a restart between two attempts) returns nothing.
 */
import { getOrder, patchOrder, rawOrders } from '../store.js';
import {
  refundablePaymentsForOrder,
  getPayment,
  getWallet,
  ledgerPush,
  releaseCoupon,
  restoreCartFromOrder,
  savePayment,
  paymentForOrder,
} from '../customer-store.js';
import {
  createRazorpayRefund,
  fetchRazorpayPayment,
  probeRazorpayPayment,
  razorpayEnabled,
} from './razorpay.js';
import { closeAlertByKey, notifyAdmins } from './staff-notify.js';
import { getOps, putOpsSoft } from '../ops-store.js';
import { IS_TEST } from './env.js';
import { isLeader } from './leader.js';

const TERMINAL = new Set(['CANCELLED', 'DELIVERED']);

/** Paise already credited back to the customer for this order (wallet portion). */
export function refundedForOrder(customerId, orderNumber) {
  const w = getWallet(customerId);
  return (w.ledger || [])
    .filter((e) => e.direction === 'CREDIT' && e.source === 'REFUND' && e.reference === orderNumber)
    .reduce((s, e) => s + Number(e.amountPaise), 0);
}

/**
 * Return whatever part of the order's wallet payment has NOT yet been refunded. Safe to call any
 * number of times; only the outstanding remainder (if any) is credited.
 * @returns {number} paise refunded by this call
 */
export function refundOrderWallet(order, note) {
  if (!order?.customerId || !(order.walletAppliedPaise > 0)) return 0;
  const outstanding =
    order.walletAppliedPaise - refundedForOrder(order.customerId, order.orderNumber);
  if (outstanding <= 0) return 0;
  const entry = ledgerPush(
    order.customerId,
    'CREDIT',
    outstanding,
    'REFUND',
    order.orderNumber,
    note || `Refund for ${order.orderNumber}`,
  );
  // Already refunded (the ledger holds this exact movement): nothing was paid this time.
  return entry.duplicate ? 0 : outstanding;
}

/**
 * Send the GATEWAY portion of a cancelled order back to the card or UPI handle it came from.
 *
 * The wallet refund above only ever covered `walletAppliedPaise`, so a fully prepaid order — the
 * normal case once prepaid is the default — returned exactly nothing: the order went to CANCELLED,
 * the goods were released, and the money stayed with Razorpay. Verified end to end before this
 * existed: paid ₹1320, cancelled, got back ₹0.
 *
 * This money does NOT go to the wallet. It returns to the original instrument, so it is recorded on
 * the payment rather than the wallet ledger — a CREDIT there would hand the customer the value a
 * second time.
 *
 * Fire-and-forget by design: a cancellation must not fail because a gateway call timed out, and the
 * idempotency key makes the retry safe. A refund we could not place is flagged on the payment and
 * pushed to the operators, because the one thing worse than a slow refund is a silent one.
 * Every captured payment on the order is refunded — the original and each paid addition — each
 * under its own idempotency key.
 * @returns {Promise<number>} paise the gateway accepted for refund
 */
export async function refundOrderGateway(order, note) {
  if (!razorpayEnabled || !order?.id) return 0;
  let total = 0;
  for (const pay of refundablePaymentsForOrder(order.id))
    total += await refundGatewayPayment(order, pay, note);
  return total;
}

/**
 * When to try a failed refund again, counted from the try that just failed (3 Dec 2026).
 *
 * It used to be twelve tries ten minutes apart and then nothing, ever. Two hours is too short for
 * the commonest cause — not enough balance in the Razorpay account — which is fixed by the next
 * day's payments or by the owner adding funds, long after the retries had stopped. So: every ten
 * minutes for the first hour (a blip clears), every hour for the first day, every six hours until
 * day three. About forty tries, and the refund goes through by itself once the cause is gone.
 */
export const REFUND_HUMAN_AFTER = 6; // tries before the owner is told it needs them (one hour)
export const REFUND_MAX_ATTEMPTS = 41; // then it stops; "Retry now" in the console still works
export function refundRetryDelayMs(attempts) {
  if (attempts < 6) return 10 * 60 * 1000;
  if (attempts < 29) return 60 * 60 * 1000;
  return 6 * 60 * 60 * 1000;
}

/**
 * What to do about each reason Razorpay gives, in the owner's words. Matched on Razorpay's own
 * sentence (their documented refund errors); anything else gets the general advice.
 */
/** @type {[RegExp, string][]} */
const REFUND_ADVICE = [
  [
    /enough balance/i,
    'Add funds to the Razorpay account. The refund then goes through by itself on the next try.',
  ],
  [
    /fully refunded already|already been processed/i,
    'Razorpay says this was already refunded. Check the payment in the Razorpay dashboard, then mark this done.',
  ],
  [
    /should be captured|not captured/i,
    'Razorpay never captured this payment, so there is nothing to refund. Check the payment in the Razorpay dashboard.',
  ],
  [
    /not a valid id|not found/i,
    'Razorpay does not know this payment under the current keys. It was probably made in test mode. Check which mode the payment was made in.',
  ],
  [
    /dispute/i,
    'The payment is under a dispute at Razorpay, so refunds are blocked until it is settled.',
  ],
  [
    /not supported/i,
    'Razorpay cannot refund this payment method. Return the money to the customer another way and mark this done.',
  ],
  [
    /timeout|timed out|aborted|network|fetch failed|ECONN|5\d\d/i,
    'Razorpay did not answer. This usually clears by itself; it will be tried again.',
  ],
];
/**
 * @param {string} reason  Razorpay's sentence
 * @param {{ canRead?: boolean|null }} [probe]  whether this server's keys can open the payment
 */
export function refundAdvice(reason, probe) {
  // "Access is forbidden" says nothing by itself. Whether the same keys can READ the payment
  // tells the two causes apart, and they need different people to fix them.
  if (/forbidden|access denied|not authori[sz]ed/i.test(String(reason || ''))) {
    if (probe?.canRead === true)
      return 'Razorpay lets this server see the payment but refuses to refund it: refunds through the API are not switched on for this Razorpay account or key. Refund it in the Razorpay dashboard now, and ask Razorpay support to allow refunds through the API so the next ones go through by themselves.';
    if (probe?.canRead === false)
      return 'This server’s Razorpay keys cannot open this payment at all. It was made under different keys — most likely in test mode before live payments were switched on — or Razorpay only accepts calls from approved IP addresses. Look for the payment in the Razorpay dashboard in both Test and Live mode.';
    return 'Razorpay refused this server. Either refunds through the API are not allowed on the account, or the payment was made under different keys (test mode). Find the payment in the Razorpay dashboard, in Test and in Live mode, and refund it there.';
  }
  const hit = REFUND_ADVICE.find(([re]) => re.test(String(reason || '')));
  return hit
    ? hit[1]
    : 'Open the payment in the Razorpay dashboard and refund it there, then mark this done.';
}

/** The saved state of one payment's refund: tries, Razorpay's reason, when it is next due. */
export const refundState = (paymentId) => getOps('refundState', String(paymentId)) || null;
const refundAlertKey = (pay) => `refund:${pay.id}`;
const rupees = (paise) => `₹${Math.round(Number(paise) / 100)}`;

/**
 * One payment's share of refundOrderGateway.
 * @returns {Promise<number>} paise accepted by the gateway on this call
 */
async function refundGatewayPayment(order, pay, note) {
  if (!pay?.razorpayPaymentId) return 0;
  const already = Number(pay.refundedPaise || 0);
  const outstanding = Number(pay.amountPaise || 0) - already;
  if (outstanding <= 0) return 0;
  const state = refundState(pay.id) || { attempts: 0 };
  const now = new Date().toISOString();
  try {
    const refund = await createRazorpayRefund({
      paymentId: pay.razorpayPaymentId,
      amountPaise: outstanding,
      // Stable per order+payment, so a retry returns the first refund instead of making another.
      idempotencyKey: `refund:${order.orderNumber}:${pay.id}`,
      notes: { order: order.orderNumber, reason: note || 'Order cancelled' },
    });
    pay.refundedPaise = already + outstanding;
    pay.refundId = refund?.id || null;
    pay.refundedAt = now;
    pay.refundFailed = null;
    savePayment(pay);
    if (state.attempts > 0) {
      // It had been failing and the owner was told. Say it is over, and take it off their list.
      putOpsSoft('refundState', pay.id, {
        ...state,
        resolved: 'REFUNDED',
        resolvedAt: now,
        nextRetryAt: null,
      });
      closeAlertByKey(refundAlertKey(pay), {
        by: 'system',
        note: `Refunded automatically after ${state.attempts} failed tries.`,
      });
      if (state.humanAlertAt)
        notifyAdmins({
          key: refundAlertKey(pay),
          done: true,
          title: 'Refund went through',
          body: `${order.orderNumber} · ${rupees(outstanding)} has now been refunded. Nothing more to do.`,
          data: { type: 'REFUND_DONE', orderId: order.id, paymentId: pay.id },
        });
    }
    return outstanding;
  } catch (e) {
    const reason = e?.message || 'Refund failed';
    // Razorpay's sentences end with a full stop; a timeout's does not. One either way.
    const said = /[.!?]$/.test(reason) ? reason : `${reason}.`;
    // After a restart `pay.refundFailed` is only true/false (the database keeps no reason) and
    // there may be no saved state yet: a refund that was already failing before this version.
    const firstFailure = !pay.refundFailed && state.attempts === 0;
    const attempts = Number(state.attempts || 0) + 1;
    pay.refundFailed = reason;
    pay.refundFailedAt = pay.refundFailedAt || now;
    pay.refundAttempts = attempts;
    savePayment(pay);
    // eslint-disable-next-line no-console
    console.error(
      `[refund] ${order.orderNumber}: gateway refund of ${outstanding} paise FAILED (attempt ${attempts}) — ${said}`,
    );
    // Ask Razorpay whether these keys can open the payment at all — it decides the advice.
    const probe = await probeRazorpayPayment(pay.razorpayPaymentId).catch(() => null);
    const gaveUp = attempts >= REFUND_MAX_ATTEMPTS;
    // Tell the owner it needs them once: after an hour of failing — or straight away for a refund
    // that was already failing before its tries were being saved, since nobody was ever given the
    // reason for those.
    const needsHuman =
      !state.humanAlertAt && (attempts >= REFUND_HUMAN_AFTER || (!firstFailure && attempts === 1));
    const next = {
      ...state,
      paymentId: pay.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      amountPaise: outstanding,
      attempts,
      reason,
      advice: refundAdvice(reason, probe),
      // what Razorpay showed when asked about the payment itself (null = could not be asked)
      gateway: probe
        ? {
            canRead: probe.canRead,
            httpStatus: probe.httpStatus,
            said: probe.said,
            status: probe.status || null,
            method: probe.method || null,
          }
        : state.gateway || null,
      firstFailedAt: state.firstFailedAt || pay.refundFailedAt || now,
      lastTriedAt: now,
      nextRetryAt: gaveUp
        ? null
        : new Date(Date.now() + refundRetryDelayMs(attempts)).toISOString(),
      humanAlertAt: needsHuman ? now : state.humanAlertAt || null,
      gaveUpAt: gaveUp ? state.gaveUpAt || now : null,
      resolved: null,
    };
    putOpsSoft('refundState', pay.id, next);
    const data = { type: 'REFUND_FAILED', orderId: order.id, paymentId: pay.id, reason };
    const key = refundAlertKey(pay);
    if (firstFailure)
      notifyAdmins({
        key,
        title: 'Refund failed — retrying',
        body: `${order.orderNumber} · ${rupees(outstanding)} could not be refunded yet. Razorpay said: ${said} We will keep trying.`,
        data,
      });
    else if (needsHuman)
      notifyAdmins({
        key,
        title: 'Refund needs you',
        body: `${order.orderNumber} · ${rupees(outstanding)} is still not refunded. Razorpay said: ${said} ${next.advice}`,
        data,
      });
    else if (gaveUp && !state.gaveUpAt)
      notifyAdmins({
        key,
        title: 'Refund stopped retrying',
        body: `${order.orderNumber} · ${rupees(outstanding)} was not refunded after ${attempts} tries over three days. Razorpay said: ${said} ${next.advice}`,
        data,
      });
    return 0;
  }
}

/**
 * Has the gateway already returned this money some other way — refunded by hand in the Razorpay
 * dashboard? Then record what Razorpay reports and stop asking. Read from Razorpay itself, never
 * assumed. Returns true when nothing is left to refund.
 */
async function settledAtGateway(order, pay) {
  const gw = await fetchRazorpayPayment(pay.razorpayPaymentId);
  const refunded = Number(gw?.amount_refunded);
  if (!gw || !Number.isFinite(refunded)) return false;
  if (refunded <= Number(pay.refundedPaise || 0)) return false;
  pay.refundedPaise = Math.min(refunded, Number(pay.amountPaise || 0));
  if (pay.refundedPaise < Number(pay.amountPaise || 0)) {
    savePayment(pay);
    return false; // partly refunded outside: the rest is still owed and still tried
  }
  const now = new Date().toISOString();
  pay.refundedAt = pay.refundedAt || now;
  pay.refundFailed = null;
  savePayment(pay);
  const state = refundState(pay.id) || { attempts: 0 };
  putOpsSoft('refundState', pay.id, {
    ...state,
    resolved: 'REFUNDED_AT_GATEWAY',
    resolvedAt: now,
    nextRetryAt: null,
  });
  closeAlertByKey(refundAlertKey(pay), {
    by: 'system',
    note: 'Razorpay shows this payment as fully refunded.',
  });
  // eslint-disable-next-line no-console
  console.log(
    `[refund] ${order.orderNumber}: Razorpay already shows ${refunded} paise refunded — recorded, no further tries.`,
  );
  return true;
}

/**
 * Retry gateway refunds that failed (review #4, 21 Nov 2026; schedule and saved state 3 Dec 2026).
 *
 * Cancelled orders with a failed refund are tried again when each is due (refundRetryDelayMs),
 * under the same idempotency key, up to REFUND_MAX_ATTEMPTS. The tries and Razorpay's reason are
 * SAVED: they used to live in memory, so every deploy started the count again and two hours later
 * the owner was told "Refund needs a human" about the same old refund, once per deploy.
 *
 * @param {{ now?: number }} [opts]  the time to judge "due" against (tests move it forward)
 * @returns {Promise<{ tried: number, refundedPaise: number }>}
 */
export async function retryFailedRefunds({ now = Date.now() } = {}) {
  if (!razorpayEnabled) return { tried: 0, refundedPaise: 0 };
  let tried = 0;
  let refundedPaise = 0;
  for (const o of rawOrders()) {
    if (o.status !== 'CANCELLED') continue;
    for (const pay of refundablePaymentsForOrder(o.id)) {
      if (!pay.refundFailed) continue;
      const state = refundState(pay.id);
      if (state?.gaveUpAt || Number(state?.attempts || 0) >= REFUND_MAX_ATTEMPTS) continue;
      if (state?.nextRetryAt && Date.parse(state.nextRetryAt) > now) continue;
      if (await settledAtGateway(o, pay)) continue;
      tried += 1;
      refundedPaise += await refundGatewayPayment(o, pay, 'Order cancelled (retry)');
    }
  }
  return { tried, refundedPaise };
}

/**
 * Try one failed refund now, whatever its schedule says — the console's "Retry now" button, for
 * after the owner has fixed the cause (added funds, say). Works on a refund that has stopped
 * retrying too. Safe to press twice: Razorpay refuses to refund more than was paid.
 *
 * @param {string} paymentId  our payment id
 * @returns {Promise<{ ok: boolean, refundedPaise: number, reason?: string, advice?: string, code?: string }>}
 */
export async function retryRefundNow(paymentId) {
  const pay = getPayment(paymentId);
  const order = pay?.orderId ? rawOrders().find((o) => o.id === pay.orderId) : null;
  if (!pay || !order)
    return { ok: false, refundedPaise: 0, code: 'NOT_FOUND', reason: 'No such payment.' };
  if (order.status !== 'CANCELLED')
    return {
      ok: false,
      refundedPaise: 0,
      code: 'NOT_CANCELLED',
      reason: 'This order is not cancelled, so nothing is owed back.',
    };
  if (!razorpayEnabled)
    return {
      ok: false,
      refundedPaise: 0,
      code: 'GATEWAY_OFF',
      reason: 'Razorpay is not configured on this server.',
    };
  if (!refundablePaymentsForOrder(order.id).some((p) => p.id === pay.id))
    return {
      ok: false,
      refundedPaise: 0,
      code: 'NOT_REFUNDABLE',
      reason: 'This payment was not captured for an order.',
    };
  const owed = () => Number(pay.amountPaise || 0) - Number(pay.refundedPaise || 0);
  if (owed() <= 0 || (await settledAtGateway(order, pay)))
    return { ok: true, refundedPaise: 0, code: 'ALREADY_REFUNDED' };
  const refundedPaise = await refundGatewayPayment(order, pay, 'Order cancelled (retry by staff)');
  if (refundedPaise > 0) return { ok: true, refundedPaise };
  const state = refundState(pay.id);
  return {
    ok: false,
    refundedPaise: 0,
    code: 'REFUND_FAILED',
    reason: state?.reason,
    advice: state?.advice,
  };
}

// Leader-gated like the expiry timer below: with more than one instance, only the lease-holder runs
// the refund-retry pass, so two servers can't both chase (and duplicate) the same failed refund.
if (!IS_TEST)
  setInterval(
    () =>
      isLeader() &&
      retryFailedRefunds().catch((e) =>
        // eslint-disable-next-line no-console
        console.error('[refund] retry pass failed', e?.message || e),
      ),
    10 * 60 * 1000,
  ).unref();

/**
 * Cancel an order: status → CANCELLED, request flag cleared, wallet refunded (idempotently), coupon
 * released. Idempotent: cancelling an already-cancelled order returns it unchanged. Never cancels a
 * DELIVERED order (callers decide what to do about that; this refuses).
 * @returns {{ order: any, changed: boolean, refundedPaise: number } | null}
 */
export function cancelOrder(orderId, { timelineStatus = 'CANCELLED' } = {}) {
  const existing = getOrder(orderId);
  if (!existing) return null;
  if (existing.status === 'DELIVERED') return { order: existing, changed: false, refundedPaise: 0 };
  let changed = false;
  const order = patchOrder(orderId, (o) => {
    if (!TERMINAL.has(o.status)) {
      o.status = 'CANCELLED';
      o.timeline.push({ status: timelineStatus, at: new Date().toISOString() });
      changed = true;
    }
    if (o.cancelRequested) {
      o.cancelRequested = false;
      changed = true;
    }
  });
  const refundedPaise = refundOrderWallet(order);
  // The gateway leg is async and must not hold up the cancellation, which is already decided.
  if (changed)
    refundOrderGateway(order, 'Order cancelled').catch(() => {
      /* refundOrderGateway already flagged and reported this */
    });
  if (order.customerId && order.couponCode) releaseCoupon(order.customerId, order.couponCode);
  // An order that never got paid for is an abandoned checkout, not a completed purchase: give the
  // basket back so "try again" is one tap, not a re-shop. Only ever fills an EMPTY cart
  // (restoreCartFromOrder refuses otherwise), so a basket built since is never clobbered.
  if (changed && existing.status === 'PENDING_PAYMENT' && order.customerId)
    restoreCartFromOrder(order.customerId, order);
  return { order, changed, refundedPaise };
}

/**
 * An order that has been PENDING_PAYMENT for longer than ORDER_RELEASE_MINUTES (default 30) is the
 * customer abandoning checkout. Until now such orders lived forever — holding the window slot, the
 * day's product cap, the coupon and the wallet debit. They now become PAYMENT_FAILED (wallet returned,
 * coupon released, slot freed by derivation). A payment that still captures later is handled by the
 * orphan path in /payments/verify (returned to the wallet).
 * @returns {number} orders expired by this pass
 */
export function expirePendingOrders({
  now = Date.now(),
  minutes = Number(process.env.ORDER_RELEASE_MINUTES) || 30,
} = {}) {
  const cutoff = now - minutes * 60 * 1000;
  let n = 0;
  // Two passes on purpose. This runs every 60s forever, and listOrders() deep-clones the entire
  // order book (JSON round-trip) just to read three fields off each one. Select first from the live
  // array without cloning, then patch — so nothing structurally mutates while we're iterating it.
  const expired = [];
  for (const o of rawOrders()) {
    if (o.status !== 'PENDING_PAYMENT') continue;
    if (new Date(o.createdAt).getTime() > cutoff) continue;
    expired.push({
      id: o.id,
      orderNumber: o.orderNumber,
      customerId: o.customerId,
      couponCode: o.couponCode,
    });
  }
  for (const o of expired) {
    if (
      failUnpaidOrder(o, {
        now,
        reason: `Checkout timed out for ${o.orderNumber}, wallet returned`,
      })
    )
      n += 1;
  }
  return n;
}

/**
 * Give up on an order that was never paid: PAYMENT_FAILED, wallet returned, coupon released, basket
 * put back. Shared by the 30-minute expiry above and by checkout itself when the gateway refuses to
 * open a payment at all (review #3, 21 Nov 2026) — that order used to sit in "awaiting payment"
 * holding the slot, the stock and the wallet money for half an hour while the customer saw an error.
 *
 * @param {{ id: string, orderNumber: string, customerId?: string, couponCode?: string }} o
 * @param {{ now?: number, reason: string }} opts
 * @returns {boolean} whether the order was failed by this call
 */
export function failUnpaidOrder(o, { now = Date.now(), reason }) {
  {
    // A payment that is no longer CREATED means the gateway has it — authorised, captured, or
    // being argued over with a bank. Expiring that order would return the wallet leg and restore
    // the cart while the money is still in flight; the capture then lands on an order that no
    // longer wants it and becomes an orphan credit. A UPI collect or a 3DS page can easily sit
    // open past thirty minutes, so this is not a narrow race.
    const pay = paymentForOrder(o.id);
    if (pay && pay.status !== 'CREATED') return false;
    let changed = false;
    const updated = patchOrder(o.id, (ord) => {
      // Re-assert inside the patch: the order may have been paid between selection and here.
      if (ord.status !== 'PENDING_PAYMENT') return;
      ord.status = 'PAYMENT_FAILED';
      ord.timeline.push({ status: 'PAYMENT_FAILED', at: new Date(now).toISOString() });
      changed = true;
    });
    if (!changed) return false;
    refundOrderWallet(updated, reason);
    if (o.customerId && o.couponCode) releaseCoupon(o.customerId, o.couponCode);
    // The customer walked away mid-payment. Put the basket back for when they return.
    if (o.customerId) restoreCartFromOrder(o.customerId, updated);
    return true;
  }
}
if (!IS_TEST) setInterval(() => isLeader() && expirePendingOrders(), 60 * 1000).unref();
