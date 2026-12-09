/**
 * Rapture7 WP-11 — who the households are, for the reports.
 *
 * Founding cohort: the first 50 households to place an order, numbered 1–50 and reported as
 * cohort 0 (test traffic left out, like every report). Worked out from the order book on each
 * call, so nothing is stored and a test order marked later drops out on its own.
 *
 * Promoter credit: verified only when the first order was placed on a day that promoter worked a
 * counter session, in that session's community. Anything else (a code typed a week later, or in
 * another community) still counts, marked "unverified".
 */
import { listOps } from '../ops-store.js';
import { reportOrders } from './test-data.js';
import { customerKeyOf, wasPlaced } from './customer-history.js';
import { normaliseCode } from './growth.js';
import { todayISO } from './dates.js';

export const FOUNDING_SIZE = 50;

/** @returns {Map<string, number>} household key → founding number (1 = the first household) */
export function foundingHouseholds(size = FOUNDING_SIZE) {
  const firstAt = new Map();
  for (const o of reportOrders()) {
    if (!wasPlaced(o)) continue;
    const k = customerKeyOf(o);
    if (!k) continue;
    const at = String(o.createdAt);
    if (!firstAt.has(k) || at < firstAt.get(k)) firstAt.set(k, at);
  }
  const ranked = [...firstAt.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return new Map(ranked.slice(0, size).map(([k], i) => [k, i + 1]));
}

/**
 * @param {string|null|undefined} code  the promoter code credited with the order
 * @param {{ createdAt: string, address?: { communityId?: string } } | null | undefined} order
 * @param {any[]} [sessions]  counter sessions (read once by callers that check many orders)
 */
export function promoterCreditVerified(code, order, sessions = listOps('counterSession')) {
  const community = order?.address?.communityId;
  if (!code || !order || !community) return false;
  const day = todayISO(Date.parse(order.createdAt));
  const c = normaliseCode(code);
  return sessions.some(
    (s) =>
      s.date === day &&
      s.communityId === community &&
      (s.promoterCodes || []).map(normaliseCode).includes(c),
  );
}
