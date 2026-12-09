/**
 * Rapture7 WP-14 — the item scorecard and trials (Build List item 15).
 *
 * Each item, over a date range, by:
 *   orders per week · households buying · repeat buyers · margin per unit · wastage in ₹
 * and a SUGGESTED group (staff decide; nothing is switched off automatically):
 *   KEEP     keep and feature      — demand at or above the middle item, margin at target
 *   REPRICE  reprice or bundle     — people buy it, but the margin (after wastage) is under target
 *   PROMOTE  promote then decide   — margin is fine (or households come back for it, or it is on
 *                                    trial) but few buy it yet
 *   DROP     drop                  — few buy it, the margin is under target, and nobody comes back
 *
 * A trial is 4 weeks (setting), then a recorded decision: keep, reprice or drop. Trials live in
 * OpsRecord 'itemTrial' — no database change.
 */
import { listCategories, listProducts } from '../store.js';
import { getOps, getSettings, listOps, putOps } from '../ops-store.js';
import { wasPlaced, customerKeyOf } from './customer-history.js';
import { reportOrders } from './test-data.js';
import { buffer } from './insights.js';
import { track } from './events.js';

export const GROUPS = {
  KEEP: 'Keep and feature',
  REPRICE: 'Reprice or bundle',
  PROMOTE: 'Promote then decide',
  DROP: 'Drop',
};
export const DECISIONS = ['KEEP', 'REPRICE', 'DROP'];
const DAY = 86_400_000;
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);
const between = (d, from, to) => !!d && d >= from && d <= to;

export function scorecardSettings() {
  const s = getSettings('itemScorecard') || {};
  return {
    targetMarginPct: Number(s.targetMarginPct ?? 25),
    repeatSharePct: Number(s.repeatSharePct ?? 40),
    trialWeeks: Number(s.trialWeeks ?? 4),
  };
}

/** A trial as the page shows it: running, due for a decision, or decided. */
export function trialView(t, now = Date.now()) {
  if (!t) return null;
  const endsAt = new Date(Date.parse(t.startedAt) + t.weeks * 7 * DAY).toISOString();
  return {
    startedAt: t.startedAt,
    weeks: t.weeks,
    endsAt,
    state: t.decision ? 'DECIDED' : now >= Date.parse(endsAt) ? 'DUE' : 'RUNNING',
    decision: t.decision || null,
    decidedAt: t.decidedAt || null,
    note: t.note || null,
    by: t.by || null,
  };
}

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Pure: the group for one row, given the range's middle demand. Exported for tests. */
export function groupOf(r, { middleOrdersPerWeek, targetMarginPct, repeatSharePct }) {
  const demandHigh = r.orders > 0 && r.ordersPerWeek >= middleOrdersPerWeek;
  const marginOk = r.revenuePaise > 0 && r.marginAfterWastagePct >= targetMarginPct;
  const comesBack = r.households > 0 && pct(r.repeatBuyers, r.households) >= repeatSharePct;
  const onTrial = r.trial && r.trial.state !== 'DECIDED';
  if (demandHigh) return marginOk ? 'KEEP' : 'REPRICE';
  if (marginOk || comesBack || onTrial) return 'PROMOTE';
  return 'DROP';
}

/** The scorecard for a delivery-date range (inclusive ISO dates). */
export function itemScorecard({ from, to }, now = Date.now()) {
  const settings = scorecardSettings();
  const weeks = Math.max(
    1,
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) + DAY) / (7 * DAY),
  );
  const live = reportOrders().filter(
    (o) => wasPlaced(o) && o.status !== 'CANCELLED' && between(o.deliveryDate, from, to),
  );
  const cats = new Map(listCategories().map((c) => [c.id, c.name]));
  const trials = new Map(listOps('itemTrial').map((t) => [t.productId, t]));
  const rows = new Map(
    listProducts()
      .filter((p) => p.isActive !== false || trials.has(p.id))
      .map((p) => [
        p.id,
        {
          id: p.id,
          name: p.name,
          category: cats.get(p.category) || p.category,
          unit: p.unit,
          isActive: p.isActive !== false,
          orders: 0,
          units: 0,
          revenue: 0,
          cost: 0,
          buyers: new Map(),
        },
      ]),
  );
  for (const o of live) {
    const who = customerKeyOf(o);
    const seen = new Set();
    for (const it of o.items || []) {
      const r = rows.get(it.productId);
      if (!r || it.free) continue;
      if (!seen.has(it.productId)) {
        r.orders += 1;
        if (who) r.buyers.set(who, (r.buyers.get(who) || 0) + 1);
        seen.add(it.productId);
      }
      r.units += Number(it.quantity) || 0;
      r.revenue += Number(it.lineTotalPaise) || 0;
      r.cost += Number(it.lineCostPaise) || 0;
    }
  }
  const waste = new Map();
  for (const d of buffer({ from, to }).days)
    if (d.wastedCostPaise != null)
      waste.set(d.productId, (waste.get(d.productId) || 0) + Number(d.wastedCostPaise));

  const scored = [...rows.values()].map((r) => {
    const wastage = Math.round(waste.get(r.id) || 0);
    const profit = r.revenue - r.cost;
    return {
      id: r.id,
      name: r.name,
      category: r.category,
      unit: r.unit,
      isActive: r.isActive,
      orders: r.orders,
      ordersPerWeek: Math.round((r.orders / weeks) * 10) / 10,
      households: r.buyers.size,
      repeatBuyers: [...r.buyers.values()].filter((n) => n >= 2).length,
      units: Math.round(r.units * 1000) / 1000,
      revenuePaise: Math.round(r.revenue),
      marginPerUnitPaise: r.units > 0 ? Math.round(profit / r.units) : null,
      marginPct: pct(profit, r.revenue),
      wastagePaise: wastage,
      marginAfterWastagePct: pct(profit - wastage, r.revenue),
      trial: trialView(trials.get(r.id), now),
    };
  });
  const middleOrdersPerWeek = median(
    scored.filter((r) => r.orders > 0).map((r) => r.ordersPerWeek),
  );
  // Money goes out as strings, like every other report.
  const list = scored.map((r) => ({
    ...r,
    group: groupOf(r, { middleOrdersPerWeek, ...settings }),
    revenuePaise: String(r.revenuePaise),
    wastagePaise: String(r.wastagePaise),
    marginPerUnitPaise: r.marginPerUnitPaise == null ? null : String(r.marginPerUnitPaise),
  }));
  list.sort((a, b) => b.ordersPerWeek - a.ordersPerWeek || b.households - a.households);
  return {
    range: { from, to },
    weeks: Math.round(weeks * 10) / 10,
    settings,
    middleOrdersPerWeek,
    groups: Object.entries(GROUPS).map(([key, label]) => ({
      key,
      label,
      count: list.filter((r) => r.group === key).length,
    })),
    trialsDue: list.filter((r) => r.trial?.state === 'DUE').length,
    items: list,
  };
}

/** Start a trial (restarts a decided one). */
/** @param {string} productId @param {{ by?: string|null }} [opts] */
export async function startTrial(productId, { by = null } = {}) {
  const before = getOps('itemTrial', productId);
  if (before && !before.decision) return { trial: trialView(before), started: false };
  const t = {
    productId,
    startedAt: new Date().toISOString(),
    weeks: scorecardSettings().trialWeeks,
    decision: null,
    by: by || null,
  };
  await putOps('itemTrial', productId, t);
  track('item_trial_set', { product_id: productId, action: 'START', weeks: t.weeks });
  return { trial: trialView(t), started: true };
}

/** Record the end-of-trial decision. */
export async function decideTrial(productId, { decision, note, by }) {
  const t = getOps('itemTrial', productId);
  if (!t) return null;
  const next = {
    ...t,
    decision,
    note: note || null,
    decidedAt: new Date().toISOString(),
    decidedBy: by || null,
  };
  await putOps('itemTrial', productId, next);
  track('item_trial_set', { product_id: productId, action: 'DECIDE', decision });
  return trialView(next);
}
