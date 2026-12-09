/**
 * Where a notification tap — or a tap on one of its action buttons — takes the customer.
 *
 * Pure on purpose (no React Native imports) so the whole table is unit-tested. The rule the app
 * follows: an action button never does something irreversible on its own. "Confirm & pay" opens the
 * confirm screen with the amount and items on it and ONE button to press; it does not place the
 * order from the notification shade. Indian consumer rules want consent for a purchase to be an
 * explicit, affirmative act with the price in view (Consumer Protection (E-Commerce) Rules 2020,
 * r.4(9)), and a debit the customer did not see is exactly what RBI's payment rules forbid.
 */

/** Category ids. No ':' or '-' — expo-notifications rejects them on iOS. */
export const CATEGORY = {
  MEAL: 'mealcheckin',
  PLAN: 'planconfirm',
  DELIVERED: 'orderdelivered',
  PLANNER: 'plannertry',
  BASKET: 'tomorrowbasket',
};

/** Action ids, shared by the category registration and this router. */
export const ACTION = {
  SNAP: 'SNAP',
  HAD: 'HAD',
  SKIP_MEAL: 'SKIP_MEAL',
  CONFIRM: 'CONFIRM',
  SKIP_DAY: 'SKIP_DAY',
  RATE: 'RATE',
  ISSUE: 'ISSUE',
  TRY_PLANNER: 'TRY_PLANNER',
  BASKET_CONFIRM: 'BASKET_CONFIRM',
  BASKET_EDIT: 'BASKET_EDIT',
  BASKET_SKIP: 'BASKET_SKIP',
};

/** The buttons each category shows. Every one brings the app forward — see the note above. */
export const CATEGORY_ACTIONS = {
  [CATEGORY.MEAL]: [
    { identifier: ACTION.SNAP, buttonTitle: 'Snap my plate' },
    { identifier: ACTION.HAD, buttonTitle: 'I had it' },
    { identifier: ACTION.SKIP_MEAL, buttonTitle: 'Skipped it' },
  ],
  [CATEGORY.PLAN]: [
    { identifier: ACTION.CONFIRM, buttonTitle: 'Confirm & pay' },
    { identifier: ACTION.SKIP_DAY, buttonTitle: 'Skip this day', destructive: true },
  ],
  [CATEGORY.DELIVERED]: [
    { identifier: ACTION.RATE, buttonTitle: 'View order' },
    { identifier: ACTION.ISSUE, buttonTitle: 'Something wrong?' },
  ],
  [CATEGORY.PLANNER]: [{ identifier: ACTION.TRY_PLANNER, buttonTitle: 'Try it' }],
  // "Tomorrow's basket is ready" (row 9). Confirm only OPENS the filled basket; checkout is still
  // the customer's own tap.
  [CATEGORY.BASKET]: [
    { identifier: ACTION.BASKET_CONFIRM, buttonTitle: 'Confirm' },
    { identifier: ACTION.BASKET_EDIT, buttonTitle: 'Edit' },
    { identifier: ACTION.BASKET_SKIP, buttonTitle: 'Skip' },
  ],
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLOTS = ['breakfast', 'lunch', 'snack', 'dinner'];

/**
 * @param {{ actionIdentifier?: string, data?: Record<string, any> }} tap  the action pressed (absent
 *        or the platform default for a plain tap) and the notification's data payload
 * @returns {{ pathname: string, params?: Record<string, string> } | null} null = stay where you are
 */
export function routeForNotification({ actionIdentifier, data } = {}) {
  const d = data || {};
  const action = Object.values(ACTION).includes(actionIdentifier) ? actionIdentifier : null;

  // staff alerts
  // Every alert the server saves carries its id. Open the Alerts list ON that alert, so the
  // message that was tapped is the first thing on screen — with its reason, what to do, and the
  // button to the orders or complaints page. (3 Dec 2026: a refund alert opened the whole orders
  // list, leaving the owner to hunt for an order the alert had already named.)
  if (d.alertId && /^[A-Za-z0-9_-]{3,80}$/.test(String(d.alertId)))
    return { pathname: '/staff/alerts', params: { alert: String(d.alertId) } };
  if (d.kind === 'PROCUREMENT_BUFFER') return { pathname: '/staff/approvals' };
  // Alerts about SOMEONE ELSE'S order, sent to the operators. They carry an orderId, so they used to
  // fall through to the customer's own order page below — which can only load the reader's own
  // orders and sat on its loading placeholders for ever (3 Dec 2026: "Refund needs a human").
  // A refund alert opens the Alerts list, which is where Razorpay's reason, what to do about it
  // and "Retry refund now" are. A support request has no staff screen in the app, so it opens the
  // same list rather than doing nothing.
  if (d.type === 'REFUND_FAILED' || d.type === 'REFUND_DONE' || d.type === 'SUPPORT_TICKET')
    return { pathname: '/staff/alerts' };
  if (d.type === 'CANCEL_REQUEST') return { pathname: '/staff/orders' };
  if (d.type === 'ORDER_ISSUE') return { pathname: '/staff/complaints' };

  // meal-time reminder
  if (d.kind === 'MEAL_CHECKIN') {
    /** @type {Record<string, string>} */
    const params = {};
    if (SLOTS.includes(d.slot)) params.slot = d.slot;
    if (action === ACTION.SNAP) params.do = 'snap';
    else if (action === ACTION.HAD) params.do = 'had';
    else if (action === ACTION.SKIP_MEAL) params.do = 'skip';
    return { pathname: '/meal-checkin', params };
  }

  // "have you tried the meal planner?" — the tap and its Try it button both open it
  if (d.kind === 'PLANNER_NUDGE') return { pathname: '/(tabs)/plan' };

  // the evening-before "confirm tomorrow's order"
  if (d.type === 'plan-confirm' && DATE_RE.test(String(d.date || ''))) {
    /** @type {Record<string, string>} */
    const params = { date: String(d.date) };
    if (action === ACTION.SKIP_DAY) params.do = 'skip';
    else if (action === ACTION.CONFIRM) params.do = 'confirm';
    return { pathname: '/confirm/[date]', params };
  }

  // "we now deliver in your area" — sent to people who asked to be told. The useful next step is
  // the one they could not take before: adding their address.
  if (d.type === 'AREA_LAUNCHED' || d.areaKey) return { pathname: '/address/new' };

  // a cut-off reminder (1, 5 or 8 PM) → the shop
  if (d.type === 'CUTOFF_REMINDER' || d.type === 'WIN_BACK') return { pathname: '/(tabs)' };

  // "Tomorrow's basket is ready: ₹X" — Confirm (or a plain tap) opens the basket filled with the
  // suggested list; Edit opens the basket with the choices; Skip goes to the shop. Never an order.
  if (d.type === 'TOMORROW_BASKET') {
    if (action === ACTION.BASKET_SKIP) return { pathname: '/(tabs)' };
    if (action === ACTION.BASKET_EDIT) return { pathname: '/cart', params: { pick: '1' } };
    const fill =
      d.choice === 'last_order' ? 'last_order' : d.choice === 'usual' ? 'usual' : 'same_weekday';
    return { pathname: '/cart', params: { fill } };
  }

  // a reply on a support request → that request's thread (ids are server-made: tkt_xxxxxxxxxx)
  if (d.type === 'TICKET_REPLY' && /^tkt_[A-Za-z0-9]+$/.test(String(d.ticketId || '')))
    return { pathname: '/support/[id]', params: { id: String(d.ticketId) } };

  // order updates
  if (d.orderId) {
    /** @type {Record<string, string>} */
    const params = { id: String(d.orderId) };
    if (action === ACTION.ISSUE) params.do = 'issue';
    else if (action === ACTION.RATE) params.do = 'rate';
    return { pathname: '/order/[id]', params };
  }

  return null;
}
