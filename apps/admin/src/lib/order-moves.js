/**
 * What a button that moves an order to another status should say (tracker 14 Dec, row 162).
 *
 * The order drawer used to name each button after the status it moves to. On a Packing order that
 * gave a green "Confirmed" button next to "Out For Delivery". Testers read it as "confirm the
 * order again", clicked it, and watched the order go back to Confirmed: the button was the
 * server's one-step-back undo, dressed as a forward step. Every button now says what it does, and
 * a step back says so in words and looks like a secondary button.
 */

/** Order of the delivery flow; a move to an earlier stage is a step back. */
const FLOW = ['PENDING_PAYMENT', 'CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

const FORWARD = {
  CONFIRMED: 'Confirm order',
  PACKING: 'Start packing',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Mark delivered',
  CANCELLED: 'Cancel order',
  PAYMENT_FAILED: 'Mark payment failed',
};

const STAGE_NAME = {
  PENDING_PAYMENT: 'Awaiting payment',
  CONFIRMED: 'Confirmed',
  PACKING: 'Packing',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
  PAYMENT_FAILED: 'Payment failed',
};

/**
 * @param {string} from  the order's status now
 * @param {string} to    the status the button moves it to
 */
export function isStepBack(from, to) {
  const a = FLOW.indexOf(from);
  const b = FLOW.indexOf(to);
  return a >= 0 && b >= 0 && b < a;
}

/**
 * @param {string} from
 * @param {string} to
 * @returns {string}
 */
export function moveLabel(from, to) {
  if (isStepBack(from, to)) return `Undo: back to ${STAGE_NAME[to] || to}`;
  return FORWARD[to] || to;
}

/**
 * The short message after a move.
 * @param {string} from
 * @param {string} to
 */
export function moveToast(from, to) {
  if (isStepBack(from, to)) return `Moved back to ${STAGE_NAME[to] || to}`;
  return `Moved to ${STAGE_NAME[to] || to}`;
}
