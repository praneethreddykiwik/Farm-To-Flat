/**
 * Customer analytics: how households find us, order, come back, drift away, and what they think.
 * Tracking brief v14 §05 (and its 24 dashboard metrics): every number readable for any period and
 * cut by community, tower and source. Worked out on each request from the order book, the
 * accounts, the ratings and the app's own events, so nothing is stored and nothing can drift.
 *
 * A "household" is one customer key (an account, or a guest's hashed mobile), as everywhere else.
 * Its community and tower are the address of its latest order. Test orders and test households are
 * left out (lib/test-data.js). No names, mobiles or flats leave this file: the lapsed list carries
 * the customer key (to open the account in admin), community and tower only.
 *
 * Dates are IST business dates (YYYY-MM-DD); `from`/`to` are inclusive.
 */
import { listCategories, listCommunities } from '../store.js';
import { listOps, getOps } from '../ops-store.js';
import { listCustomerRecords, hasAddress, defaultAddress } from '../customer-store.js';
import { wasPlaced, customerKeyOf, isErased } from './customer-history.js';
import { addDaysISO, todayISO } from './dates.js';
import { reportOrders, isTestHousehold } from './test-data.js';
import { listEvents } from './events.js';

const DAY = 864e5;
const IST_MS = 5.5 * 36e5;
const IN_HAND = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);

export const GRAINS = ['day', 'week', 'month'];

export const CHANNELS = {
  STALL: 'Stall / promoter code',
  INVITE: 'Neighbour’s invite',
  APP: 'Straight from the app',
  UNKNOWN: 'Not recorded',
};

/** Life stage by days since the last order (and first order for "new"). */
export const LIFECYCLE = [
  { key: 'NEW', label: 'New (first order ≤ 14 days)' },
  { key: 'ACTIVE', label: 'Active (ordered ≤ 7 days)' },
  { key: 'COOLING', label: 'Cooling (8–14 days)' },
  { key: 'AT_RISK', label: 'At risk (15–30 days)' },
  { key: 'LAPSED', label: 'Lapsed (31+ days)' },
];

const istDate = (iso) => (iso ? todayISO(Date.parse(iso)) : null);
const istParts = (iso) => {
  const d = new Date(Date.parse(iso) + IST_MS);
  return { hour: d.getUTCHours(), weekday: (d.getUTCDay() + 6) % 7 }; // 0 = Monday
};
const between = (d, from, to) => !!d && d >= from && d <= to;
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
const round1 = (n) => Math.round(n * 10) / 10;
const daysBetween = (a, b) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const paise = (o) =>
  IN_HAND.has(o.status) ? Number(o.subtotalPaise ?? o.totalPaise ?? 0) || 0 : 0;

export function weekOf(iso) {
  const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDaysISO(iso, -((wd + 6) % 7));
}

/** The bucket a date falls in for a grain: the day, the Monday of its week, or the 1st of its month. */
export function bucketOf(iso, grain) {
  if (grain === 'month') return `${iso.slice(0, 7)}-01`;
  if (grain === 'week') return weekOf(iso);
  return iso;
}

/** Every bucket from `from` to `to`, in order. */
export function bucketsBetween(from, to, grain) {
  const out = [];
  let b = bucketOf(from, grain);
  while (b <= to) {
    out.push(b);
    if (grain === 'month') {
      const [y, m] = b.split('-').map(Number);
      b = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`;
    } else b = addDaysISO(b, grain === 'week' ? 7 : 1);
  }
  return out;
}

/** Sane query → filters. Unknown values are dropped, never trusted. */
export function filtersOf(query = {}) {
  const ok = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const today = todayISO();
  let to = ok(query.to) ? String(query.to) : today;
  let from = ok(query.from) ? String(query.from) : addDaysISO(to, -29);
  if (from > to) [from, to] = [to, from];
  if (from < addDaysISO(to, -800)) from = addDaysISO(to, -800);
  const span = daysBetween(from, to) + 1;
  const grain = GRAINS.includes(query.grain)
    ? String(query.grain)
    : span > 120
      ? 'month'
      : span > 31
        ? 'week'
        : 'day';
  const id = (s) => (/^[\w-]{1,64}$/.test(String(s || '')) ? String(s) : null);
  const tower =
    String(query.tower || '')
      .trim()
      .slice(0, 40) || null;
  const channel = Object.hasOwn(CHANNELS, String(query.channel || ''))
    ? String(query.channel)
    : null;
  const lapsedDays = Math.min(120, Math.max(7, Number.parseInt(query.lapsedDays, 10) || 14));
  return { from, to, grain, community: id(query.community), tower, channel, lapsedDays };
}

function channelOf(customerId) {
  const attr = customerId ? getOps('attribution', customerId) : null;
  if (attr?.promoterCode) return 'STALL';
  if (attr?.referrerId) return 'INVITE';
  if (attr?.heardFrom) return 'APP';
  return 'UNKNOWN';
}

/** Every real household with its placed orders (oldest first), where it lives and how it came. */
function households() {
  const placed = reportOrders()
    .filter(wasPlaced)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  const byKey = new Map();
  for (const o of placed) {
    const k = customerKeyOf(o);
    if (!k) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(o);
  }
  const out = [];
  for (const [key, orders] of byKey) {
    if (isTestHousehold(key, orders)) continue;
    const last = orders[orders.length - 1];
    const customerId = orders.find((o) => o.customerId)?.customerId || null;
    out.push({
      key,
      customerId,
      orders,
      dates: orders.map((o) => istDate(o.createdAt)),
      community: last.address?.communityId || null,
      communityName: last.address?.communityName || null,
      tower: String(last.address?.block || '').trim() || null,
      channel: channelOf(customerId),
    });
  }
  return out;
}

const matches = (h, f) =>
  (!f.community || h.community === f.community) &&
  (!f.tower || (h.tower || '').toLowerCase() === f.tower.toLowerCase()) &&
  (!f.channel || h.channel === f.channel);

/** Accounts (not erased, not test) with where they live, for sign-ups and "never ordered". */
function accounts(byCustomerId) {
  const out = [];
  for (const c of listCustomerRecords()) {
    if (!c?.id || isErased(c)) continue;
    const h = byCustomerId.get(c.id);
    if (!h && isTestHousehold(c.id, [])) continue;
    const signup = istDate(c.createdAt);
    const addr = h ? null : defaultAddress(c.id);
    out.push({
      id: c.id,
      signup,
      household: h || null,
      hasAddress: hasAddress(c.id),
      community: addr?.communityId || null,
      tower: String(addr?.block || '').trim() || null,
    });
  }
  return out;
}

/** Headline numbers for one window, so the same code gives "this period" and "the one before". */
function headline(hs, accs, from, to) {
  let orders = 0;
  let revenue = 0;
  let inHand = 0;
  let cancelled = 0;
  const active = new Set();
  const fresh = new Set();
  const weekly = new Map();
  for (const h of hs) {
    h.orders.forEach((o, i) => {
      const d = h.dates[i];
      if (!between(d, from, to)) return;
      orders += 1;
      if (IN_HAND.has(o.status)) {
        inHand += 1;
        revenue += paise(o);
      } else cancelled += 1;
      active.add(h.key);
      if (i === 0) fresh.add(h.key);
      const w = weekOf(d);
      if (!weekly.has(w)) weekly.set(w, new Set());
      weekly.get(w).add(h.key);
    });
  }
  const repeaters = hs.filter(
    (h) => active.has(h.key) && h.dates.filter((d) => d <= to).length >= 2,
  ).length;
  const signups = accs.filter((a) => between(a.signup, from, to));
  const weeks = [...weekly.values()];
  return {
    activeHouseholds: active.size,
    newHouseholds: fresh.size,
    returningHouseholds: active.size - fresh.size,
    orders,
    cancelledOrders: cancelled,
    revenuePaise: revenue,
    aovPaise: inHand ? Math.round(revenue / inHand) : 0,
    ordersPerHousehold: active.size ? round1(orders / active.size) : 0,
    repeatRatePct: pct(repeaters, active.size),
    weeklyOrderingHouseholds: weeks.length
      ? round1(weeks.reduce((s, x) => s + x.size, 0) / weeks.length)
      : 0,
    signups: signups.length,
    signupsWithoutOrder: signups.filter((a) => !a.household).length,
  };
}

/** One row per bucket: orders, money, households (new vs returning) and sign-ups. */
function series(hs, accs, f) {
  const keys = bucketsBetween(f.from, f.to, f.grain);
  const rows = new Map(
    keys.map((b) => [
      b,
      { bucket: b, orders: 0, revenuePaise: 0, act: new Set(), fresh: new Set(), signups: 0 },
    ]),
  );
  for (const h of hs) {
    h.orders.forEach((o, i) => {
      const d = h.dates[i];
      if (!between(d, f.from, f.to)) return;
      const r = rows.get(bucketOf(d, f.grain));
      if (!r) return;
      r.orders += 1;
      r.revenuePaise += paise(o);
      r.act.add(h.key);
      if (i === 0) r.fresh.add(h.key);
    });
  }
  for (const a of accs) {
    if (!between(a.signup, f.from, f.to)) continue;
    const r = rows.get(bucketOf(a.signup, f.grain));
    if (r) r.signups += 1;
  }
  return keys.map((b) => {
    const r = rows.get(b);
    return {
      bucket: b,
      orders: r.orders,
      revenuePaise: r.revenuePaise,
      activeHouseholds: r.act.size,
      newHouseholds: r.fresh.size,
      returningHouseholds: r.act.size - r.fresh.size,
      signups: r.signups,
    };
  });
}

/** Sign-up → address → 1st → 2nd → 3rd+ order, for accounts made in the window. */
function funnel(accs, f) {
  const cohort = accs.filter((a) => between(a.signup, f.from, f.to));
  const n = (min) => cohort.filter((a) => (a.household?.orders.length || 0) >= min).length;
  const steps = [
    { key: 'signup', label: 'Signed up', count: cohort.length },
    {
      key: 'address',
      label: 'Added an address',
      count: cohort.filter((a) => a.hasAddress || a.household).length,
    },
    { key: 'first', label: 'First order', count: n(1) },
    { key: 'second', label: 'Second order', count: n(2) },
    { key: 'third', label: 'Third order or more', count: n(3) },
  ];
  return steps.map((s, i) => ({
    ...s,
    pctOfStart: pct(s.count, steps[0].count),
    pctOfPrevious: i === 0 ? 100 : pct(s.count, steps[i - 1].count),
  }));
}

/**
 * Weekly cohorts by the week of the first order (at most the last 12 in the window): size, the
 * share who ordered again in each of the next 8 weeks (null for weeks not yet reached), and the
 * second order within 7 and 30 days (null until the whole cohort has had that long).
 */
function cohorts(hs, f) {
  const lastWeek = weekOf(f.to);
  let firstWeek = weekOf(f.from);
  if (firstWeek < addDaysISO(lastWeek, -77)) firstWeek = addDaysISO(lastWeek, -77);
  const groups = new Map();
  for (const h of hs) {
    // A cohort is households whose first order falls inside the window (and the last 12 weeks).
    if (h.dates[0] > f.to || h.dates[0] < f.from) continue;
    const w = weekOf(h.dates[0]);
    if (w < firstWeek || w > lastWeek) continue;
    if (!groups.has(w)) groups.set(w, []);
    groups.get(w).push(h);
  }
  return [...groups.keys()].sort().map((w) => {
    const list = groups.get(w);
    const retention = [];
    for (let k = 1; k <= 8; k += 1) {
      const ws = addDaysISO(w, 7 * k);
      if (ws > f.to) {
        retention.push(null);
        continue;
      }
      const we = addDaysISO(ws, 6);
      retention.push(
        pct(
          list.filter((h) => h.dates.some((d, i) => i > 0 && d >= ws && d <= we)).length,
          list.length,
        ),
      );
    }
    const within = (days) => {
      if (addDaysISO(addDaysISO(w, 6), days) > f.to) return null;
      return pct(
        list.filter((h) => h.dates.length > 1 && daysBetween(h.dates[0], h.dates[1]) <= days)
          .length,
        list.length,
      );
    };
    return {
      week: w,
      households: list.length,
      retention,
      secondIn7Pct: within(7),
      secondIn30Pct: within(30),
    };
  });
}

const bucketCount = (values, edges) =>
  edges.map(({ label, min, max }) => ({
    label,
    count: values.filter((v) => v >= min && v <= max).length,
  }));

/** How often active households order in the window, and the gap between one order and the next. */
function frequency(hs, f) {
  const perHousehold = [];
  const gaps = [];
  for (const h of hs) {
    const n = h.dates.filter((d) => between(d, f.from, f.to)).length;
    if (n) perHousehold.push(n);
    for (let i = 1; i < h.dates.length; i += 1)
      if (between(h.dates[i], f.from, f.to)) gaps.push(daysBetween(h.dates[i - 1], h.dates[i]));
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  return {
    ordersPerHousehold: bucketCount(perHousehold, [
      { label: '1 order', min: 1, max: 1 },
      { label: '2–3', min: 2, max: 3 },
      { label: '4–6', min: 4, max: 6 },
      { label: '7–12', min: 7, max: 12 },
      { label: '13+', min: 13, max: Infinity },
    ]),
    daysBetweenOrders: bucketCount(gaps, [
      { label: 'Same day', min: 0, max: 0 },
      { label: '1 day', min: 1, max: 1 },
      { label: '2–3 days', min: 2, max: 3 },
      { label: '4–7 days', min: 4, max: 7 },
      { label: '8–14 days', min: 8, max: 14 },
      { label: '15–30 days', min: 15, max: 30 },
      { label: '31+ days', min: 31, max: Infinity },
    ]),
    medianDaysBetween: sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null,
  };
}

/** Where every household stands on `to`, plus the lapsed list (no names, no mobiles). */
function lifecycle(hs, accs, f) {
  const counts = Object.fromEntries(LIFECYCLE.map((s) => [s.key, 0]));
  const lapsed = [];
  for (const h of hs) {
    const upto = h.dates.filter((d) => d <= f.to);
    if (!upto.length) continue;
    const since = daysBetween(upto[upto.length - 1], f.to);
    const age = daysBetween(upto[0], f.to);
    const stage =
      age <= 14
        ? 'NEW'
        : since <= 7
          ? 'ACTIVE'
          : since <= 14
            ? 'COOLING'
            : since <= 30
              ? 'AT_RISK'
              : 'LAPSED';
    counts[stage] += 1;
    if (since >= f.lapsedDays) {
      const kept = h.orders.filter((_, i) => h.dates[i] <= f.to);
      lapsed.push({
        key: h.key,
        customerId: h.customerId,
        community: h.communityName,
        tower: h.tower,
        channel: h.channel,
        lastOrder: upto[upto.length - 1],
        daysSince: since,
        orders: upto.length,
        spentPaise: kept.reduce((s, o) => s + paise(o), 0),
      });
    }
  }
  lapsed.sort((a, b) => b.spentPaise - a.spentPaise || a.daysSince - b.daysSince);
  const neverOrdered = accs.filter((a) => !a.household && a.signup && a.signup <= f.to).length;
  return {
    stages: LIFECYCLE.map((s) => ({ ...s, count: counts[s.key] })),
    neverOrdered,
    lapsedDays: f.lapsedDays,
    lapsedTotal: lapsed.length,
    lapsed: lapsed.slice(0, 50),
  };
}

/** Basket value by which order it is (1st, 2nd, 3rd, 4th+), basket sizes and value bands. */
function baskets(hs, f) {
  const ord = [0, 1, 2, 3].map((i) => ({ label: ['1st', '2nd', '3rd', '4th+'][i], n: 0, sum: 0 }));
  const lines = [];
  const values = [];
  for (const h of hs) {
    h.orders.forEach((o, i) => {
      if (!between(h.dates[i], f.from, f.to) || !IN_HAND.has(o.status)) return;
      const v = paise(o);
      const b = ord[Math.min(i, 3)];
      b.n += 1;
      b.sum += v;
      lines.push((o.items || []).length);
      values.push(v / 100);
    });
  }
  return {
    aovByOrder: ord.map((b) => ({
      label: b.label,
      orders: b.n,
      aovPaise: b.n ? Math.round(b.sum / b.n) : 0,
    })),
    itemsPerOrder: bucketCount(lines, [
      { label: '1–3 items', min: 0, max: 3 },
      { label: '4–6', min: 4, max: 6 },
      { label: '7–10', min: 7, max: 10 },
      { label: '11–15', min: 11, max: 15 },
      { label: '16+', min: 16, max: Infinity },
    ]),
    valueBands: bucketCount(values, [
      { label: 'Under ₹200', min: 0, max: 199.99 },
      { label: '₹200–399', min: 200, max: 399.99 },
      { label: '₹400–599', min: 400, max: 599.99 },
      { label: '₹600–999', min: 600, max: 999.99 },
      { label: '₹1,000+', min: 1000, max: Infinity },
    ]),
  };
}

/** When people place orders: weekday, hour (IST) and the two together. */
function timing(hs, f) {
  const weekdays = Array.from({ length: 7 }, () => 0);
  const hours = Array.from({ length: 24 }, () => 0);
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const h of hs)
    h.orders.forEach((o, i) => {
      if (!between(h.dates[i], f.from, f.to)) return;
      const { hour, weekday } = istParts(o.createdAt);
      weekdays[weekday] += 1;
      hours[hour] += 1;
      grid[weekday][hour] += 1;
    });
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return {
    byWeekday: DAYS.map((d, i) => ({ label: d, orders: weekdays[i] })),
    byHour: hours.map((n, h) => ({
      hour: h,
      label: `${String(h).padStart(2, '0')}:00`,
      orders: n,
    })),
    heatmap: DAYS.map((d, i) => ({ label: d, hours: grid[i] })),
  };
}

/** Products by households buying, and how many came back for the same item. */
function productReach(hs, f) {
  const catName = new Map(listCategories().map((c) => [c.id, c.name]));
  const byProduct = new Map();
  let newLines = 0;
  let returningLines = 0;
  const catNew = new Map();
  const catRet = new Map();
  for (const h of hs)
    h.orders.forEach((o, i) => {
      if (!between(h.dates[i], f.from, f.to) || !IN_HAND.has(o.status)) return;
      for (const it of o.items || []) {
        const id = it.productId || it.name;
        if (!id) continue;
        if (!byProduct.has(id))
          byProduct.set(id, { name: it.name || id, buyers: new Map(), orders: 0, revenuePaise: 0 });
        const p = byProduct.get(id);
        p.orders += 1;
        p.revenuePaise += Number(it.lineTotalPaise || 0);
        p.buyers.set(h.key, (p.buyers.get(h.key) || 0) + 1);
        const cat = it.categoryName || catName.get(it.categoryId) || 'Other';
        const m = i === 0 ? catNew : catRet;
        m.set(cat, (m.get(cat) || 0) + Number(it.lineTotalPaise || 0));
        if (i === 0) newLines += 1;
        else returningLines += 1;
      }
    });
  const top = [...byProduct.values()]
    .map((p) => {
      const repeat = [...p.buyers.values()].filter((n) => n >= 2).length;
      return {
        name: p.name,
        households: p.buyers.size,
        orders: p.orders,
        repeatHouseholds: repeat,
        repeatPct: pct(repeat, p.buyers.size),
        revenuePaise: p.revenuePaise,
      };
    })
    .sort((a, b) => b.households - a.households || b.revenuePaise - a.revenuePaise)
    .slice(0, 15);
  const share = (m) => {
    const total = [...m.values()].reduce((s, v) => s + v, 0);
    return Object.fromEntries([...m].map(([k, v]) => [k, pct(v, total)]));
  };
  const cats = [...new Set([...catNew.keys(), ...catRet.keys()])];
  return {
    top,
    categoryMix: cats
      .map((c) => ({
        category: c,
        firstOrderPct: share(catNew)[c] || 0,
        laterOrdersPct: share(catRet)[c] || 0,
      }))
      .sort((a, b) => b.laterOrdersPct + b.firstOrderPct - (a.laterOrdersPct + a.firstOrderPct)),
    lines: { firstOrders: newLines, laterOrders: returningLines },
  };
}

/** Community by community (or tower by tower inside one community). */
function places(hs, f) {
  const names = new Map(listCommunities().map((c) => [c.id, c.name]));
  const by = f.community ? (h) => h.tower || 'No tower' : (h) => h.community || 'unknown';
  const label = f.community ? (k) => k : (k) => names.get(k) || 'Unknown';
  const groups = new Map();
  for (const h of hs) {
    const k = by(h);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(h);
  }
  const rows = [...groups].map(([k, list]) => {
    const head = headline(list, [], f.from, f.to);
    const lapsed = list.filter((h) => {
      const upto = h.dates.filter((d) => d <= f.to);
      return upto.length && daysBetween(upto[upto.length - 1], f.to) >= f.lapsedDays;
    }).length;
    return {
      key: k,
      label: label(k),
      households: list.length,
      activeHouseholds: head.activeHouseholds,
      newHouseholds: head.newHouseholds,
      orders: head.orders,
      revenuePaise: head.revenuePaise,
      aovPaise: head.aovPaise,
      repeatRatePct: head.repeatRatePct,
      lapsedHouseholds: lapsed,
    };
  });
  return {
    level: f.community ? 'tower' : 'community',
    rows: rows.sort((a, b) => b.revenuePaise - a.revenuePaise),
  };
}

/** New households by source over time, and how each source's households come back. */
function sources(hs, f) {
  const keys = bucketsBetween(f.from, f.to, f.grain);
  const rows = new Map(
    keys.map((b) => [b, Object.fromEntries(Object.keys(CHANNELS).map((c) => [c, 0]))]),
  );
  const stats = Object.fromEntries(
    Object.keys(CHANNELS).map((c) => [c, { n: 0, second30: 0, orders: 0 }]),
  );
  for (const h of hs) {
    if (!between(h.dates[0], f.from, f.to)) continue;
    const r = rows.get(bucketOf(h.dates[0], f.grain));
    if (r) r[h.channel] += 1;
    const s = stats[h.channel];
    s.n += 1;
    s.orders += h.dates.filter((d) => d <= f.to).length;
    if (h.dates.length > 1 && daysBetween(h.dates[0], h.dates[1]) <= 30 && h.dates[1] <= f.to)
      s.second30 += 1;
  }
  return {
    series: keys.map((b) => ({ bucket: b, ...rows.get(b) })),
    summary: Object.entries(stats).map(([k, s]) => ({
      key: k,
      label: CHANNELS[k],
      newHouseholds: s.n,
      secondIn30Pct: pct(s.second30, s.n),
      ordersPerHousehold: s.n ? round1(s.orders / s.n) : 0,
    })),
  };
}

const FEATURES = [
  ['voice_order_used', 'Voice ordering'],
  ['repeat_basket_used', 'Order again'],
  ['product_story_viewed', 'Product stories'],
  ['planner_opened', 'Meal planner'],
  ['leaderboard_viewed', 'Leaderboard'],
  ['referral_link_shared', 'Shared an invite'],
  ['tomorrow_basket_action', 'Tomorrow’s basket'],
  ['cutoff_reminder_opened', 'Opened a reminder'],
];

/** What people do in the app (from our own events): the shopping funnel, features, and top events. */
function engagement(hs, f, filtered) {
  const fromMs = Date.parse(`${f.from}T00:00:00+05:30`);
  const toMs = Date.parse(`${f.to}T23:59:59.999+05:30`);
  const allowed = filtered ? new Set(hs.map((h) => h.customerId).filter(Boolean)) : null;
  const events = listEvents({ fromMs, toMs }).filter(
    (e) => !allowed || (e.customerId && allowed.has(e.customerId)),
  );
  const who = new Map();
  const counts = new Map();
  for (const e of events) {
    counts.set(e.name, (counts.get(e.name) || 0) + 1);
    if (!e.customerId) continue;
    if (!who.has(e.name)) who.set(e.name, new Set());
    who.get(e.name).add(e.customerId);
  }
  const uniq = (n) => who.get(n)?.size || 0;
  const steps = [
    ['product_viewed', 'Viewed a product'],
    ['cart_updated', 'Added to basket'],
    ['checkout_started', 'Started checkout'],
    ['order_placed', 'Placed an order'],
  ].map(([key, label]) => ({ key, label, customers: uniq(key) }));
  const active = new Set(events.map((e) => e.customerId).filter(Boolean)).size;
  return {
    eventsTotal: events.length,
    activeInApp: active,
    funnel: steps.map((s, i) => ({
      ...s,
      pctOfStart: pct(s.customers, steps[0].customers),
      pctOfPrevious: i === 0 ? 100 : pct(s.customers, steps[i - 1].customers),
    })),
    features: FEATURES.map(([key, label]) => ({
      key,
      label,
      customers: uniq(key),
      uses: counts.get(key) || 0,
      pctOfActive: pct(uniq(key), active),
    })),
    topEvents: [...counts]
      .map(([name, n]) => ({ name, count: n, customers: uniq(name) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 12),
  };
}

const COMPLAINT_LABELS = {
  DAMAGED: 'Damaged',
  MISSING: 'Missing item',
  WRONG_ITEM: 'Wrong item',
  QUALITY: 'Not fresh',
  OTHER: 'Something else',
};

/** Ratings, complaints and refunds for the window. */
function voice(hs, f, filtered) {
  const allowed = filtered ? new Set(hs.map((h) => h.customerId).filter(Boolean)) : null;
  const ok = (cid) => !allowed || (cid && allowed.has(cid));
  const reviews = listOps('review').filter(
    (r) => ok(r.customerId) && between(istDate(r.at), f.from, f.to),
  );
  const stars = [1, 2, 3, 4, 5].map((s) => ({
    stars: s,
    label: `${s}★`,
    count: reviews.filter((r) => Number(r.rating) === s).length,
  }));
  const fromMs = Date.parse(`${f.from}T00:00:00+05:30`);
  const toMs = Date.parse(`${f.to}T23:59:59.999+05:30`);
  const complaints = listEvents({ fromMs, toMs, name: 'complaint_raised' }).filter((e) =>
    ok(e.customerId),
  );
  const refunds = listEvents({ fromMs, toMs, name: 'order_refunded' }).filter((e) =>
    ok(e.customerId),
  );
  const reasons = new Map();
  for (const c of complaints) {
    const r = String(c.props?.reason || 'OTHER');
    reasons.set(r, (reasons.get(r) || 0) + 1);
  }
  let orders = 0;
  for (const h of hs) orders += h.dates.filter((d) => between(d, f.from, f.to)).length;
  const total = reviews.length;
  return {
    ratings: stars,
    ratingCount: total,
    averageRating: total
      ? Math.round((reviews.reduce((s, r) => s + Number(r.rating || 0), 0) / total) * 100) / 100
      : null,
    promoterPct: pct(reviews.filter((r) => Number(r.rating) >= 5).length, total),
    detractorPct: pct(reviews.filter((r) => Number(r.rating) <= 3).length, total),
    complaints: complaints.length,
    complaintRatePct: pct(complaints.length, orders),
    complaintReasons: [...reasons]
      .map(([k, n]) => ({ key: k, label: COMPLAINT_LABELS[k] || k, count: n }))
      .sort((a, b) => b.count - a.count),
    refunds: refunds.length,
    refundRatePct: pct(refunds.length, orders),
  };
}

/** The pick lists for the filter bar: communities with their towers, and sources. */
function options(hs) {
  const towers = new Map();
  for (const h of hs) {
    if (!h.community) continue;
    if (!towers.has(h.community)) towers.set(h.community, new Set());
    if (h.tower) towers.get(h.community).add(h.tower);
  }
  return {
    communities: listCommunities()
      .map((c) => ({
        id: c.id,
        name: c.name,
        towers: [...(towers.get(c.id) || [])].sort((a, b) =>
          a.localeCompare(b, 'en', { numeric: true }),
        ),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    channels: Object.entries(CHANNELS).map(([key, label]) => ({ key, label })),
    grains: GRAINS,
  };
}

/** Everything the Customer analytics page draws, for one set of filters. */
export function customerAnalytics(query = {}) {
  const f = filtersOf(query);
  const all = households();
  const hs = all.filter((h) => matches(h, f));
  const filtered = !!(f.community || f.tower || f.channel);
  const byCustomerId = new Map(all.filter((h) => h.customerId).map((h) => [h.customerId, h]));
  const allAccs = accounts(byCustomerId);
  // An account that has ordered goes where its household goes. One that never ordered is placed by
  // its saved address; it has no source yet, so a source filter leaves it out.
  const accs = !filtered
    ? allAccs
    : allAccs.filter((a) =>
        a.household
          ? matches(a.household, f)
          : !f.channel &&
            (!f.community || a.community === f.community) &&
            (!f.tower || (a.tower || '').toLowerCase() === f.tower.toLowerCase()),
      );
  const span = daysBetween(f.from, f.to) + 1;
  const prevTo = addDaysISO(f.from, -1);
  const prevFrom = addDaysISO(prevTo, -(span - 1));
  return {
    filters: f,
    previous: { from: prevFrom, to: prevTo },
    filtered,
    kpis: headline(hs, accs, f.from, f.to),
    previousKpis: headline(hs, accs, prevFrom, prevTo),
    series: series(hs, accs, f),
    funnel: funnel(accs, f),
    cohorts: cohorts(hs, f),
    frequency: frequency(hs, f),
    lifecycle: lifecycle(hs, accs, f),
    baskets: baskets(hs, f),
    timing: timing(hs, f),
    products: productReach(hs, f),
    places: places(hs, f),
    sources: sources(hs, f),
    engagement: engagement(hs, f, filtered),
    voice: voice(hs, f, filtered),
    options: options(all),
    generatedAt: new Date().toISOString(),
  };
}
