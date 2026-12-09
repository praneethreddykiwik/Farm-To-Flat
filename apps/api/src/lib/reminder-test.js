/**
 * D5 — the reminder test, design A against design B (Rapture7 WP-9; Tracking Event List
 * "Reminder test: design A against design B"): orders per household a week, and the share with
 * notifications off or reminders muted, for each design and by community. Aggregates only.
 */
import { listOps } from '../ops-store.js';
import { customersWithDevices, defaultAddress } from '../customer-store.js';
import { nudgeStateOf } from './nudges.js';
import { isTestHousehold, reportOrders } from './test-data.js';
import { listOrdersForCustomer } from '../store.js';
import { todayISO } from './dates.js';

const COUNTS = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const r2 = (n) => Math.round(n * 100) / 100;

/** @param {{ from: string, to: string }} range IST dates, inclusive */
export function reminderTestReport({ from, to }) {
  const days = Math.max(
    1,
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5 + 1,
  );
  const weeks = days / 7;
  const withDevice = new Set(customersWithDevices());
  const orders = reportOrders().filter((o) => {
    if (!COUNTS.has(o.status) || !o.customerId) return false;
    const d = todayISO(Date.parse(o.createdAt));
    return d >= from && d <= to;
  });
  const ordersBy = new Map();
  for (const o of orders) ordersBy.set(o.customerId, (ordersBy.get(o.customerId) || 0) + 1);
  const blank = () => ({ households: 0, orders: 0, notificationsOff: 0, muted: 0 });
  const byDesign = { A: blank(), B: blank() };
  const byCommunity = {};
  for (const row of listOps('reminderDesign')) {
    const cid = row.id;
    const design = row.design === 'B' ? 'B' : 'A';
    if (isTestHousehold(cid, listOrdersForCustomer(cid))) continue;
    const comm = defaultAddress(cid)?.communityId || 'unknown';
    const key = `${comm}|${design}`;
    byCommunity[key] = byCommunity[key] || { communityId: comm, design, ...blank() };
    for (const t of [byDesign[design], byCommunity[key]]) {
      t.households += 1;
      t.orders += ordersBy.get(cid) || 0;
      if (!withDevice.has(cid)) t.notificationsOff += 1;
      if (nudgeStateOf(cid).remindersMuted) t.muted += 1;
    }
  }
  const view = (t) => ({
    ...t,
    ordersPerHouseholdWeek: t.households ? r2(t.orders / t.households / weeks) : null,
    notificationsOffPct: pct(t.notificationsOff, t.households),
    mutedPct: pct(t.muted, t.households),
  });
  return {
    weeks: r2(weeks),
    A: view(byDesign.A),
    B: view(byDesign.B),
    byCommunity: Object.values(byCommunity).map(view),
  };
}
