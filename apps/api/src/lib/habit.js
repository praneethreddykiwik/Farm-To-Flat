/**
 * Rapture7 WP-15 — the habit report (Build List item 28; D9 "ordering three weeks running").
 *
 *   - order-frequency spread: households by how many mornings they ordered in the range
 *   - each household's timeline (the mornings it ordered) and its weekly streak
 *   - a tower cut, with flats per tower (entered by staff) for share of flats
 *   - filters: "no order in N days" and "first but no second"
 *
 * Households are keyed the same way as every other report (customerKeyOf) and test orders are
 * left out (reportOrders). Flats live on the community's OpsRecord 'communityMeta': no SQL.
 */
import { getCommunity, listCommunities } from '../store.js';
import { getOps } from '../ops-store.js';
import { wasPlaced, customerKeyOf } from './customer-history.js';
import { reportOrders } from './test-data.js';
import { addDaysISO, todayISO } from './dates.js';
import { weekStart } from './insights.js';

const DAY = 86_400_000;
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
export const SPREAD = [
  { key: '1', label: 'Once', min: 1, max: 1 },
  { key: '2', label: 'Twice', min: 2, max: 2 },
  { key: '3-4', label: '3–4 times', min: 3, max: 4 },
  { key: '5-8', label: '5–8 times', min: 5, max: 8 },
  { key: '9+', label: '9 or more', min: 9, max: Infinity },
];

/** Flats entered for a community: { flats, towers: { [block]: flats } }. */
export function flatsOf(communityId) {
  const m = getOps('communityMeta', communityId) || {};
  return { flats: m.flats ?? null, towers: m.towers || {} };
}

/**
 * Weeks in a row (Monday weeks) with an order, counting back from this week — or from last week,
 * so a household that ordered every week but not yet this week keeps its streak.
 */
export function streakOf(weeks, today = todayISO()) {
  const set = new Set(weeks);
  let w = weekStart(today);
  if (!set.has(w)) w = addDaysISO(w, -7);
  let n = 0;
  while (set.has(w)) {
    n += 1;
    w = addDaysISO(w, -7);
  }
  return n;
}

/**
 * @param {{from:string,to:string}} range  delivery mornings
 * @param {{ communityId?: string, noOrderDays?: number, filter?: 'firstNoSecond'|'quiet'|'', now?: number }} opts
 */
export function habitReport({ from, to }, opts = {}) {
  const now = opts.now ?? Date.now();
  const today = todayISO(now);
  const byHouse = new Map();
  for (const o of reportOrders()
    .filter((x) => wasPlaced(x) && x.status !== 'CANCELLED')
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))) {
    const k = customerKeyOf(o);
    if (!k) continue;
    if (!byHouse.has(k)) byHouse.set(k, []);
    byHouse.get(k).push(o);
  }
  const households = [];
  for (const [key, all] of byHouse) {
    const last = all[all.length - 1];
    const communityId = last.address?.communityId || null;
    if (opts.communityId && communityId !== opts.communityId) continue;
    const inRange = all.filter((o) => o.deliveryDate >= from && o.deliveryDate <= to);
    const mornings = [...new Set(all.map((o) => o.deliveryDate))].sort();
    const lastMorning = mornings[mornings.length - 1];
    const daysSinceLast = Math.max(
      0,
      Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastMorning}T00:00:00Z`)) / DAY),
    );
    const delivered = all.filter((o) => o.status === 'DELIVERED');
    households.push({
      key,
      customerId: last.customerId || null,
      community: last.address?.communityName || getCommunity(communityId)?.name || '—',
      communityId,
      tower: last.address?.block || '—',
      flat: last.address?.flat || null,
      firstMorning: mornings[0],
      lastMorning,
      daysSinceLast,
      ordersAllTime: all.length,
      ordersInRange: inRange.length,
      timeline: [...new Set(inRange.map((o) => o.deliveryDate))].sort(),
      streakWeeks: streakOf(
        mornings.map((d) => weekStart(d)),
        today,
      ),
      firstButNoSecond: all.length === 1 && delivered.length === 1,
    });
  }
  const active = households.filter((h) => h.ordersInRange > 0);
  const spread = SPREAD.map((b) => ({
    ...b,
    max: b.max === Infinity ? null : b.max,
    households: active.filter((h) => h.ordersInRange >= b.min && h.ordersInRange <= b.max).length,
  }));

  // Tower cut, with share of flats where staff entered them.
  const towers = new Map();
  for (const h of households) {
    const k = `${h.communityId}|${h.tower}`;
    const t = towers.get(k) || {
      communityId: h.communityId,
      community: h.community,
      tower: h.tower,
      households: 0,
      orderingInRange: 0,
      ordersInRange: 0,
      threeWeeksRunning: 0,
    };
    t.households += 1;
    if (h.ordersInRange > 0) t.orderingInRange += 1;
    t.ordersInRange += h.ordersInRange;
    if (h.streakWeeks >= 3) t.threeWeeksRunning += 1;
    towers.set(k, t);
  }
  const towerRows = [...towers.values()]
    .map((t) => {
      const f = flatsOf(t.communityId).towers[t.tower] ?? null;
      return { ...t, flats: f, shareOfFlatsPct: f ? pct(t.households, f) : null };
    })
    .sort((a, b) => b.ordersInRange - a.ordersInRange || a.tower.localeCompare(b.tower));
  const communities = listCommunities()
    .filter((c) => !opts.communityId || c.id === opts.communityId)
    .map((c) => {
      const hs = households.filter((h) => h.communityId === c.id);
      const f = flatsOf(c.id);
      return {
        id: c.id,
        name: c.name,
        flats: f.flats,
        towerFlats: f.towers,
        households: hs.length,
        orderingInRange: hs.filter((h) => h.ordersInRange > 0).length,
        ordersInRange: hs.reduce((n, h) => n + h.ordersInRange, 0),
        threeWeeksRunning: hs.filter((h) => h.streakWeeks >= 3).length,
        shareOfFlatsPct: f.flats ? pct(hs.length, f.flats) : null,
      };
    });

  const quietDays = Number(opts.noOrderDays) > 0 ? Number(opts.noOrderDays) : 14;
  let list = households;
  if (opts.filter === 'firstNoSecond') list = households.filter((h) => h.firstButNoSecond);
  else if (opts.filter === 'quiet') list = households.filter((h) => h.daysSinceLast >= quietDays);
  else list = active;
  list = [...list].sort(
    (a, b) => b.ordersInRange - a.ordersInRange || a.daysSinceLast - b.daysSinceLast,
  );
  return {
    range: { from, to },
    households: households.length,
    orderingInRange: active.length,
    threeWeeksRunning: households.filter((h) => h.streakWeeks >= 3).length,
    firstButNoSecond: households.filter((h) => h.firstButNoSecond).length,
    noOrderDays: quietDays,
    quiet: households.filter((h) => h.daysSinceLast >= quietDays).length,
    spread,
    communities,
    towers: towerRows,
    filter: opts.filter || '',
    list: list.slice(0, 500),
    listTotal: list.length,
  };
}
