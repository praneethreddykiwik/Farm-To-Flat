/**
 * Clean numbers (Rapture7 WP-7): test orders and test households never reach a report.
 *
 * An order is TEST when any of these holds:
 *   1. an operator marked the order as test (Admin → Orders), or
 *   2. an operator marked its household as test (Admin → Customers), or
 *   3. it was placed from a staff number (Admin → Access: owner, admin, procurement, fulfilment), or
 *   4. it was placed from a number on DEV_OTP_ALLOWLIST (the fixed sign-in code for app review).
 *
 * Rules 3 and 4 catch the ~40 orders the team placed while building, with nobody marking anything.
 * An operator can also UNMARK a household caught by rule 3 or 4 ("this is a real customer who
 * happens to work for us") — an explicit mark always wins over a rule.
 *
 * Test orders stay in operations (packing list, driver list, the order screen): a test order placed
 * for the dry run still has to be packed. They are left out of the Friday report, Weekly insights,
 * habit report, reminder lift, basket breakers, leaderboard, metrics and every export.
 *
 * Stored in the generic OpsRecord table (kind `testMark`), so no database change is needed.
 *   id `order:<orderId>`  or  `household:<customerKey>`,  data { test: boolean, by, at, note }
 */
import { listOrders } from '../store.js';
import { listOps, getOps, putOps } from '../ops-store.js';
import { findStaffByMobile } from '../access-store.js';
import { customerKeyOf } from './customer-history.js';

const digits = (m) =>
  String(m || '')
    .replace(/\D/g, '')
    .slice(-10);

const allowlist = () =>
  new Set(
    String(process.env.DEV_OTP_ALLOWLIST || '')
      .split(',')
      .map(digits)
      .filter(Boolean),
  );

/** The mobile an order was placed from (the delivery snapshot carries it). */
const mobileOf = (o) => digits(o?.mobile || o?.address?.mobile || o?.delivery?.mobile);

/** Why a household counts as test by RULE (not by a mark), or null. */
export function ruleReason(o) {
  const m = mobileOf(o);
  if (!m) return null;
  if (findStaffByMobile(m)) return 'staff number';
  if (allowlist().has(m)) return 'app-review number';
  return null;
}

/**
 * Is this order test? Returns { test, why } — `why` is shown next to the badge in the admin.
 * @param {any} o an order
 */
export function testStatus(o) {
  if (!o) return { test: false, why: null };
  const om = getOps('testMark', `order:${o.id}`);
  if (om && typeof om.test === 'boolean') return { test: om.test, why: om.test ? 'marked' : null };
  const key = customerKeyOf(o);
  const hm = key ? getOps('testMark', `household:${key}`) : null;
  if (hm && typeof hm.test === 'boolean')
    return { test: hm.test, why: hm.test ? 'household marked' : null };
  const rule = ruleReason(o);
  return rule ? { test: true, why: rule } : { test: false, why: null };
}

export const isTestOrder = (o) => testStatus(o).test;

/** The order book with test orders taken out — what every report reads. */
export const reportOrders = () => listOrders().filter((o) => !isTestOrder(o));

/** Same filter for a list the caller already has. */
export const withoutTest = (orders) => orders.filter((o) => !isTestOrder(o));

/** Is this household test (by mark or by the rule on any of its orders)? */
export function isTestHousehold(key, orders = []) {
  const hm = getOps('testMark', `household:${key}`);
  if (hm && typeof hm.test === 'boolean') return hm.test;
  return orders.some((o) => customerKeyOf(o) === key && ruleReason(o));
}

/**
 * Mark (or unmark) an order or a household. Durable: the operator is told it is saved.
 * @param {'order'|'household'} target
 */
export async function setTestMark(target, id, test, { by = 'admin', note = '' } = {}) {
  const rec = { test: !!test, by, at: new Date().toISOString(), note: String(note).slice(0, 200) };
  await putOps('testMark', `${target}:${id}`, rec);
  return rec;
}

/** What the admin shows: every explicit mark, plus counts of what the rules catch. */
export function testSummary() {
  const marks = listOps('testMark').map((r) => {
    const [target, ...rest] = String(r.id).split(':');
    return { target, id: rest.join(':'), test: r.test, by: r.by, at: r.at, note: r.note || '' };
  });
  const all = listOrders();
  const test = all.filter(isTestOrder);
  const byWhy = {};
  for (const o of test) {
    const w = testStatus(o).why || 'marked';
    byWhy[w] = (byWhy[w] || 0) + 1;
  }
  return { orders: all.length, testOrders: test.length, byWhy, marks };
}
