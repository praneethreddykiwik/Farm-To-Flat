/**
 * What the server's answer to POST /payments/verify means, for a payment the gateway reported as
 * successful.
 *
 * Pure on purpose — no React Native — so the decision is unit-tested and the three screens that pay
 * (checkout, the planner's confirm-a-day, add-to-order) cannot disagree about it.
 *
 * "The gateway took the money" and "the order was placed" are two different facts. A payment can be
 * captured for an order that was cancelled, or had its packing cut-off pass, while the payment sheet
 * was still open; the server then keeps the money safe in the wallet and says so with
 * `orphaned: true` (apps/api lib/capture.js). Every screen used to say "Order confirmed" / "Items
 * added" for any answer at all, because the mock server never sends that branch.
 *
 * Every field is read defensively: an older server answers an already-captured payment with no
 * `order` and no `orphaned`, and then the order the screen already holds is the best we have.
 */

import { t } from './i18n';
import { formatPaise } from './money';

/** Statuses of an order that exists: placed, and from then on only moving towards the door. */
const PLACED = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);

/**
 * @param {any} res            the verify response body
 * @param {any} [heldOrder]    the order the screen got from POST /orders, used only when the answer
 *                             carries none
 * @returns {{ placed: boolean, order: any, reason: string|null, walletBalancePaise: string|null }}
 */
export function verifyOutcome(res, heldOrder = null) {
  const answered = res?.order || null;
  const order = answered || heldOrder || null;
  const walletBalancePaise =
    res?.walletBalancePaise != null && res.walletBalancePaise !== ''
      ? String(res.walletBalancePaise)
      : null;
  const reason = res?.reason ? String(res.reason) : null;
  // Only an order the SERVER just described can contradict the payment. The held one is from before
  // paying, so it is still "awaiting payment" by definition and says nothing either way.
  const turnedAway = res?.orphaned === true || (!!answered?.status && !PLACED.has(answered.status));
  return { placed: !turnedAway, order, reason, walletBalancePaise };
}

/**
 * Where the money is, in one sentence, for a payment that bought nothing. Names the wallet balance
 * only when the server sent one — a missing balance must never be printed as ₹0.
 * @param {{ walletBalancePaise: string|null }} outcome
 * @param {string} [lang]
 */
export function inWalletSentence(outcome, lang = 'en') {
  return outcome?.walletBalancePaise != null
    ? t('paidInWalletBalance', lang, { balance: formatPaise(outcome.walletBalancePaise) })
    : t('paidInWallet', lang);
}

/**
 * Toast for an order payment that arrived for an order that could no longer take it.
 * @param {{ reason: string|null, walletBalancePaise: string|null }} outcome
 * @param {string} [lang]
 */
export function orderNotPlacedCopy(outcome, lang = 'en') {
  return {
    title: t('orderNotPlacedTitle', lang),
    message: inWalletSentence(outcome, lang),
  };
}

/**
 * Toast for a payment for added items that could not be attached to the order.
 * @param {{ reason: string|null, walletBalancePaise: string|null }} outcome
 * @param {string} [lang]  English when left out, word for word as before
 */
export function itemsNotAddedCopy(outcome, lang = 'en') {
  const why = outcome?.reason === 'ORDER_CUTOFF_PASSED' ? t('ordClosedForChanges', lang) : '';
  return {
    title: t('ordItemsNotAdded', lang),
    message: `${why}${inWalletSentence(outcome, lang)}`,
  };
}

/**
 * Toast for cash-on-delivery items added to an order: names what the door amount grew by when the
 * server says (`addedPaise`), and stays silent about the amount when it does not.
 * @param {any} res  the add-items response body
 * @param {string} [lang]  English when left out, word for word as before
 */
export function itemsAddedCopy(res, lang = 'en') {
  const added = Number(res?.addedPaise);
  return Number.isFinite(added) && added > 0
    ? {
        title: t('ordItemsAdded', lang),
        message: t('ordMoreAtDoor', lang, { amount: formatPaise(added) }),
      }
    : { title: t('ordItemsAdded', lang) };
}

/**
 * The message of an error the API sent, or `fallback` for anything else.
 *
 * A pay screen's catch also receives its own bugs. One of those — reading `.id` of an order that
 * was not there — reached a customer as a toast saying "Cannot read property 'id' of null", right
 * after a payment that had gone through. Only the server's own words are ever shown; the transport
 * gives every API and network error the shape { status, code, message } (api/baseQuery.js).
 * @param {any} e
 * @param {string} fallback
 */
export function apiMessage(e, fallback) {
  const fromApi =
    !!e && !(e instanceof Error) && typeof e.code === 'string' && typeof e.message === 'string';
  return (fromApi && e.message) || fallback;
}
