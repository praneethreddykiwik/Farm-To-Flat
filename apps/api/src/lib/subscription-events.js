/**
 * Thin wrapper over events.track() for the microgreens module (Part 4 of the spec). Every
 * subscription event carries the same business context — subscription id, community, pack, size —
 * so the admin dashboard (M21) can group by any of them for any date range. Personal data never
 * goes in: track()'s clean() already drops name/mobile/flat keys, and we pass none here.
 *
 * Never throws (track() is soft): recording a box move must never be the reason the move fails.
 */
import { track } from './events.js';

/** Business-only props shared by every event for one subscription. */
function base(sub) {
  return {
    subscription_id: sub?.id || null,
    community: sub?.communityId || null,
    pack: sub?.planId || null,
    size: sub?.sizeKey || null,
  };
}

/**
 * Record a subscription/box event.
 * @param {string} name   one of the microgreens EVENT_NAMES
 * @param {object} sub    the subscription (for context + customerId)
 * @param {object} [extra] event-specific props (box_number, delivery_date, amount_paise, reason…)
 */
export function trackSub(name, sub, extra = {}) {
  return track(name, { ...base(sub), ...extra }, { customerId: sub?.customerId || null });
}
