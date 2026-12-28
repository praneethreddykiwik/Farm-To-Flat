/**
 * The tracking events in Rapture7's Developer Tracking Brief (19 Nov 2026) — recorded on OUR
 * server, in the OpsRecord table (kind 'event'). No third-party analytics SDK, no paid attribution
 * service: the brief asks for none, and every one of these facts already passes through the API.
 *
 * Privacy (DPDP): an event carries the account id and business facts (order value, community,
 * tower, source) — never a name, a mobile number or a flat. The weekly export goes further and
 * replaces the account id with a one-way key, so the agency reading it never sees who anyone is.
 *
 * Server-side events are recorded where the fact happens (sign-in, address saved, order placed,
 * delivered, refunded, referral paid, waitlist vote, reminder sent). A short allowlist of events
 * that only the phone can see (install referrer, checkout opened, link shared, reorder tapped,
 * voice used, reminder opened) comes in through POST /api/v1/events.
 *
 * Writes are SOFT: recording must never be the reason a customer cannot sign in or order.
 */
import { randomBytes } from 'node:crypto';
import { countOps, getOps, getSettings, listOps, putOpsSoft } from '../ops-store.js';
import { onTimeOf, recordDeliveryTiming } from './delivery-timing.js';

/** Every event the brief names, with its phase. Anything else is refused. */
export const EVENT_NAMES = {
  // NOW
  signed_in: 'server',
  community_selected: 'server',
  install_source_captured: 'client',
  source_answered: 'server',
  order_placed: 'server',
  order_delivered: 'server',
  order_refunded: 'server',
  referral_reward_applied: 'server',
  waitlist_vote: 'server',
  // NEXT
  cutoff_reminder_sent: 'server',
  cutoff_reminder_opened: 'client',
  checkout_started: 'client',
  referral_link_shared: 'client',
  repeat_basket_used: 'client',
  voice_order_used: 'client',
  // LATER (built early, 20 Nov 2026 — each is one line in the app)
  product_viewed: 'client',
  product_story_viewed: 'client',
  // Rapture7 WP-12: a "Goes with" item added from a story card, one tap.
  story_goes_with_added: 'client',
  // Rapture7 WP-13: the tracker moved on a staff tap; an item short at packing; "running late".
  order_stage_changed: 'server',
  item_short: 'server',
  order_late_notice_sent: 'server',
  // Rapture7 WP-14: a trial started or decided on the item scorecard.
  item_trial_set: 'server',
  // Rapture7 WP-16: stored before, now also events. Categories and numbers only — never the
  // customer's own words.
  order_edited: 'server',
  complaint_raised: 'server',
  feedback_given: 'server',
  wastage_recorded: 'server',
  ticket_opened: 'server',
  account_exit: 'server',
  cart_updated: 'client',
  // Meal planner usage (strategy discussion, 22 Nov 2026)
  planner_nudge_shown: 'client',
  planner_nudge_tapped: 'client',
  planner_nudge_dismissed: 'client',
  planner_opened: 'client',
  plan_generated: 'client',
  plan_scheduled: 'client',
  // Rapture7 row 27: "Confirm tomorrow's order" pressed on the planner's confirm screen.
  plan_order_confirmed: 'client',
  meal_logged: 'server',
  // Rapture7 Build List rows 2 and 25 (9 Dec 2026). Tracking Event List names; the WhatsApp one
  // has no event of its own in the list (only the `whatsapp_consent` property), so it follows
  // notification_permission_set.
  notification_permission_set: 'server',
  whatsapp_consent_set: 'server',
  current_source_answered: 'server',
  // Community leaderboard (Leaderboard Strategy v4 §06; Build List 29g)
  leaderboard_unlocked: 'server',
  leaderboard_opt_in: 'server',
  leaderboard_viewed: 'client',
  leaderboard_prize_awarded: 'server',
  // Rapture7 Build List rows 9 and 10 (Tracking Event List rows 33–35, 9 Dec 2026). 'client' so the
  // app may send them; the server also records the push versions itself.
  tomorrow_basket_prompt_sent: 'client',
  tomorrow_basket_action: 'client',
  offer_reminder_shown: 'client',
  // Reusable bags (Build List row 4, 9 Dec 2026): the packer's or driver's count saved on an order.
  bag_count_recorded: 'server',
  // Rapture7 WP-8: the mornings a household chose ("Which mornings?"), with where it was asked.
  ordering_days_set: 'server',
  // Rapture7 WP-9: a household placed on reminder design A or B.
  reminder_design_assigned: 'server',
  // Rapture7 WP-9: a lapsed household was nudged (day 7 in-app, day 14 WhatsApp).
  win_back_sent: 'server',
  // Rapture7 WP-6: meal planner consent given or withdrawn (server), and the app's own tap.
  planner_consent: 'server',
  planner_consent_given: 'client',
  // Microgreens subscription module (Part 4 — Events to record). Business facts only: subscription
  // id, community, pack, size, box number, dates, amounts — never a name, mobile or flat (clean()
  // drops those anyway). These let the admin dashboard (M21) count growth, boxes, skips and cancels.
  subscription_started: 'server',
  subscription_payment_failed: 'server',
  box_scheduled: 'server', // a delivery date is set or changed (moved)
  box_sown: 'server',
  box_harvested: 'server',
  box_handed_over: 'server',
  box_delivered: 'server',
  box_skipped: 'server',
  change_refused: 'server', // a skip/change tried inside the notice window
  subscription_paused: 'server',
  subscription_resumed: 'server',
  pack_changed: 'server', // pack or size changed
  subscription_cancelled: 'server',
  box_refunded: 'server', // staff refunded one box to the wallet (M19/R25)
  first_box_rating: 'server',
  grower_problem_reported: 'server',
  renewal_reminded: 'server', // a renewal reminder was sent (M9/R12)
  subscription_renewed: 'server', // a renewal payment extended the subscription
  subscription_lapsed: 'server', // not renewed within the grace window
  addon_prompt_sent: 'server', // the evening-before add-on prompt went out (M10/M20)
  addon_order_placed: 'server', // a vegetable order was added on a microgreens delivery day (M20)
  waitlist_joined: 'server', // a household joined the waitlist at capacity (R20/M20)
  waitlist_invited: 'server', // a waitlisted household was invited when a place opened (R20/M20)
};

export const CLIENT_EVENTS = Object.keys(EVENT_NAMES).filter((n) => EVENT_NAMES[n] === 'client');

const newId = () => `ev_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;

/** Keep only small, flat, non-personal values: strings ≤120, numbers, booleans. */
function clean(props = {}) {
  const out = {};
  for (const [k, v] of Object.entries(props || {}).slice(0, 25)) {
    if (!/^[a-z_]{1,40}$/.test(k)) continue;
    if (/mobile|phone|name|flat|email|address/.test(k)) continue; // never personal data
    if (typeof v === 'string') out[k] = v.slice(0, 120);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean' || v === null) out[k] = v;
  }
  return out;
}

/**
 * Record an event. Never throws.
 * @param {string} name   one of EVENT_NAMES
 * @param {object} [props]
 * @param {{ customerId?: string|null, at?: string }} [who]
 */
export function track(name, props = {}, { customerId = null, at } = {}) {
  try {
    if (!EVENT_NAMES[name]) return null;
    // Admin → Friday report → Events: tracking as a whole, or one event, can be switched off.
    const t = getSettings('tracking');
    if (t.enabled === false || (t.disabledEvents || []).includes(name)) return null;
    const ev = {
      name,
      customerId: customerId || null,
      at: at || new Date().toISOString(),
      props: clean(props),
    };
    return putOpsSoft('event', newId(), ev);
  } catch {
    return null;
  }
}

/** Events in a date range (ISO instants), newest first. */
/**
 * How many events this customer logged since `fromMs` — counted over the in-memory rows WITHOUT
 * cloning the whole (large, 730-day) event table, which POST /events used to do on every call
 * (16 Dec 2026: O(all events) per request, a customer-triggered amplifier).
 */
export function countEventsSince(customerId, fromMs) {
  return countOps('event', (e) => e.customerId === customerId && Date.parse(e.at) >= fromMs);
}

export function listEvents({ fromMs = 0, toMs = Date.now() + 864e5, name = null } = {}) {
  return listOps('event')
    .filter(
      (e) => (!name || e.name === name) && Date.parse(e.at) >= fromMs && Date.parse(e.at) <= toMs,
    )
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

/** Which app sent the request: React Native on Android uses okhttp; on iOS, CFNetwork/Darwin. */
export function platformOf(req) {
  const ua = String(req.get?.('user-agent') || '');
  if (/okhttp|android/i.test(ua)) return 'android';
  if (/cfnetwork|darwin|iphone|ipad/i.test(ua)) return 'ios';
  return 'web';
}

/**
 * order_delivered, with on_time (by the END of the order's window — early counts as on time; the
 * stored answer from lib/delivery-timing.js, the single source) and bags_returned (what the driver
 * counted back at the door, when they did). Unknown window → on_time null, never a guess.
 */
export function trackDelivered(order) {
  if (!order?.id || order.status !== 'DELIVERED') return;
  let onTime = null;
  try {
    recordDeliveryTiming(order);
    onTime = onTimeOf(order);
  } catch {
    onTime = null;
  }
  const bags = getOps('bagCount', order.id);
  track(
    'order_delivered',
    {
      order_id: order.id,
      delivered_at: order.deliveredAt || new Date().toISOString(),
      on_time: onTime,
      // WP-16: left at the door with a photo, rather than handed over.
      left_at_door: (order.timeline || []).some((t) => t?.status === 'DELIVERED' && t.leftAtDoor),
      ...(bags && typeof bags.returned === 'number' ? { bags_returned: bags.returned } : {}),
      ...(bags && typeof bags.out === 'number' ? { bags_out: bags.out } : {}),
    },
    { customerId: order.customerId },
  );
}
