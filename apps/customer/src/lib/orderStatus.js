/**
 * The words for an order's status, and for a reported problem's status.
 *
 * Pure on purpose — no React Native — so the table is unit-tested against the statuses the server
 * really sends. The pill used to key "PACKED" while the server says "PACKING", so an order on the
 * packing bench printed the raw code in grey: nobody saw it because the mock never packs an order.
 */

/** Every status the server gives a customer's order (apps/api serialize.js `orderCustomer`). */
export const ORDER_STATUS_LABEL = {
  PENDING_PAYMENT: 'Awaiting payment',
  PAYMENT_FAILED: 'Payment failed',
  CONFIRMED: 'Confirmed',
  PACKING: 'Being packed',
  OUT_FOR_DELIVERY: 'On its way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

/** A code we have no words for still reads as words: "SOME_NEW_STATE" → "Some new state". */
export function inWords(code) {
  const s = String(code ?? '')
    .replace(/_/g, ' ')
    .trim()
    .toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

/** @param {string|null|undefined} status */
export const orderStatusLabel = (status) => ORDER_STATUS_LABEL[status] || inWords(status);

/** A problem the customer reported on an order (server: OPEN, RESOLVED, DECLINED). */
export const ISSUE_STATUS_LABEL = {
  OPEN: 'Being reviewed',
  RESOLVED: 'Resolved',
  DECLINED: 'Declined',
};

/** Never throws on a missing status: an issue with none is one we are still looking at. */
export const issueStatusLabel = (status) =>
  ISSUE_STATUS_LABEL[status] || inWords(status) || ISSUE_STATUS_LABEL.OPEN;
