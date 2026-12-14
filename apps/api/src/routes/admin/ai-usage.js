/**
 * GET /admin/ai-usage — every AI model the app uses, ours and the outside services, in one report
 * (14 Dec 2026, owner's ask). Admin or above (not listed in auth.js RULES = deny by default), and
 * not open to View only: the top-users table names customers.
 *
 * Filters (all optional): from, to (IST dates, inclusive; default the last 7 days), feature, engine,
 * model, outcome (ok | failed), customer (id or mobile), grain (day | hour).
 *
 * Numbers come from lib/ai-usage.js: one event per model call. A "request" is one thing a customer
 * asked for (a photo, a plan); it can make more than one call when a service fails and the next is
 * tried, or when our model is asked before Groq.
 */
import { Router } from 'express';
import { asyncHandler } from '../../http.js';
import { addDaysISO, todayISO } from '../../lib/dates.js';
import {
  KEEP_DAYS,
  OWN_MODEL_ID,
  OWN_MODEL_NAME,
  eventsBetween,
  latestLimits,
} from '../../lib/ai-usage.js';
import { getCustomer, getCustomerIdByMobile } from '../../customer-store.js';
import { maskMobile } from '../../lib/customer-history.js';
import { lensGroqEnabled, lensModelEnabled, lensModelStatus } from '../../lib/lens-model.js';
import { describeAi } from '../../lib/ai-providers.js';

export const adminAiUsageRouter = Router();

const FEATURES = {
  lens: 'Lens (photo search)',
  calories: 'Calorie photo',
  planner: 'Meal planner',
  names: 'Product name suggestions',
  other: 'Other',
};
const ENGINES = {
  own: `${OWN_MODEL_NAME} (our model)`,
  groq: 'Groq',
  gemini: 'Gemini',
  together: 'Together',
  custom: 'Custom service',
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const IST_MS = 330 * 60_000;
const istHour = (t) => new Date(t + IST_MS).getUTCHours();
const istDay = (t) => todayISO(t);

function pct(n, d) {
  return d ? Math.round((n / d) * 1000) / 10 : null;
}
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[i];
}
/** Count, success, timing and token summary of a list of events. */
function stats(evs) {
  const ms = evs.map((e) => e.ms).sort((a, b) => a - b);
  const ok = evs.filter((e) => e.ok).length;
  const ti = evs.reduce((s, e) => s + (e.ti || 0), 0);
  const to = evs.reduce((s, e) => s + (e.to || 0), 0);
  const withTokens = evs.filter((e) => e.ti || e.to).length;
  return {
    calls: evs.length,
    ok,
    failed: evs.length - ok,
    okPct: pct(ok, evs.length),
    avgMs: ms.length ? Math.round(ms.reduce((s, x) => s + x, 0) / ms.length) : null,
    p50Ms: quantile(ms, 0.5),
    p95Ms: quantile(ms, 0.95),
    maxMs: ms.length ? ms[ms.length - 1] : null,
    tokensIn: ti,
    tokensOut: to,
    avgTokens: withTokens ? Math.round((ti + to) / withTokens) : null,
  };
}
function groupBy(evs, key) {
  const m = new Map();
  for (const e of evs) {
    const k = key(e);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(e);
  }
  return m;
}

function customerLabel(c) {
  if (!c) return { id: null, name: 'Staff (admin console)', mobile: null };
  const rec = getCustomer(c);
  return {
    id: c,
    name: rec?.name || 'No name yet',
    mobile: rec?.mobile ? maskMobile(rec.mobile) : null,
  };
}

/** Pure, exported for tests: the whole report from a list of events. */
export function aiUsageReport(all, overflow, q = {}) {
  const today = todayISO();
  const to = ISO.test(String(q.to || '')) ? String(q.to) : today;
  let from = ISO.test(String(q.from || '')) ? String(q.from) : addDaysISO(to, -6);
  if (from > to) from = to;
  const grain = q.grain === 'hour' ? 'hour' : 'day';

  let customer = String(q.customer || '').trim();
  if (/^\d{10}$/.test(customer)) customer = getCustomerIdByMobile(customer) || `none:${customer}`;

  const inRange = all.filter((e) => {
    const d = istDay(e.t);
    return d >= from && d <= to;
  });
  // The lists to choose from come from the whole range, before the other filters.
  const options = {
    features: [...new Set(inRange.map((e) => e.f))].map((id) => ({
      id,
      label: FEATURES[id] || id,
    })),
    engines: [...new Set(inRange.map((e) => e.e))].map((id) => ({
      id,
      label: ENGINES[id] || id,
    })),
    models: [...new Set(inRange.map((e) => e.m).filter(Boolean))],
  };

  const evs = inRange.filter(
    (e) =>
      (!q.feature || e.f === q.feature) &&
      (!q.engine || e.e === q.engine) &&
      (!q.model || e.m === q.model) &&
      (!q.outcome || (q.outcome === 'ok' ? e.ok : !e.ok)) &&
      (!customer || e.c === customer),
  );

  // Requests: one per customer ask. Answered = one of its calls was shown to the customer.
  const reqs = groupBy(evs, (e) => e.r);
  let answered = 0;
  for (const list of reqs.values()) if (list.some((e) => e.win)) answered += 1;

  // Lens: who answered each photo.
  const lensReqs = [
    ...groupBy(
      evs.filter((e) => e.f === 'lens'),
      (e) => e.r,
    ).values(),
  ];
  const lens = { photos: lensReqs.length, own: 0, ownGuess: 0, outside: 0, none: 0, ownAsked: 0 };
  // How sure Drishti was on each photo it saw (its best guess), to show how close it came.
  const sure = { notLoaded: 0, under50: 0, from50: 0, from80: 0, from95: 0, notOurs: 0 };
  const ownMs = [];
  for (const list of lensReqs) {
    const w = list.find((e) => e.win);
    const own = list.find((e) => e.e === 'own');
    if (own) {
      lens.ownAsked += 1;
      ownMs.push(own.ms);
      if (own.go) sure.notOurs += 1;
      if (!own.ok || typeof own.gp !== 'number') sure.notLoaded += 1;
      else if (own.gp >= 0.95) sure.from95 += 1;
      else if (own.gp >= 0.8) sure.from80 += 1;
      else if (own.gp >= 0.5) sure.from50 += 1;
      else sure.under50 += 1;
    }
    if (!w) lens.none += 1;
    else if (w.e === 'own') w.g ? (lens.ownGuess += 1) : (lens.own += 1);
    else lens.outside += 1;
  }
  lens.ownPct = pct(lens.own + lens.ownGuess, lens.photos);
  lens.sure = sure;
  lens.outsidePct = pct(lens.outside, lens.photos);

  // Over time, per engine.
  const bucketOf = (t) =>
    grain === 'hour' ? `${istDay(t)} ${String(istHour(t)).padStart(2, '0')}:00` : istDay(t);
  const buckets = [];
  if (grain === 'day') for (let d = from; d <= to; d = addDaysISO(d, 1)) buckets.push(d);
  const series = new Map(buckets.map((b) => [b, { bucket: b, calls: 0, failed: 0, ms: 0 }]));
  for (const e of evs) {
    const b = bucketOf(e.t);
    if (!series.has(b)) series.set(b, { bucket: b, calls: 0, failed: 0, ms: 0 });
    const s = series.get(b);
    s.calls += 1;
    s[e.e] = (s[e.e] || 0) + 1;
    if (!e.ok) s.failed += 1;
    s.ms += e.ms;
  }
  const over = [...series.values()]
    .sort((a, b) => (a.bucket < b.bucket ? -1 : 1))
    .map((s) => ({ ...s, avgMs: s.calls ? Math.round(s.ms / s.calls) : null, ms: undefined }));

  const byFeature = [...groupBy(evs, (e) => e.f)].map(([f, list]) => ({
    feature: f,
    label: FEATURES[f] || f,
    requests: new Set(list.map((e) => e.r)).size,
    customers: new Set(list.map((e) => e.c).filter(Boolean)).size,
    ...stats(list),
  }));
  const byModel = [...groupBy(evs, (e) => `${e.e}|${e.m}`)].map(([k, list]) => {
    const [engine, model] = k.split('|');
    return {
      engine,
      engineLabel: ENGINES[engine] || engine,
      model,
      kind: list[0].k,
      shown: list.filter((e) => e.win).length,
      ...stats(list),
    };
  });
  const errors = [
    ...groupBy(
      evs.filter((e) => !e.ok),
      (e) => `${e.e}|${e.st || 'unknown'}`,
    ),
  ].map(([k, list]) => {
    const [engine, reason] = k.split('|');
    return { engine, reason, n: list.length, last: list[list.length - 1].t };
  });
  errors.sort((a, b) => b.n - a.n);

  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, calls: 0 }));
  for (const e of evs) hours[istHour(e.t)].calls += 1;

  const byCustomer = [...groupBy(evs, (e) => e.c || '')].map(([c, list]) => {
    const per = {};
    for (const e of list) per[e.f] = (per[e.f] || 0) + 1;
    const reqIds = new Set(list.map((e) => e.r));
    return {
      ...customerLabel(c || null),
      requests: reqIds.size,
      calls: list.length,
      byFeature: per,
      own: list.filter((e) => e.e === 'own' && e.win).length,
      outside: list.filter((e) => e.e !== 'own' && e.win).length,
      failed: list.filter((e) => !e.ok).length,
      tokens: list.reduce((s, e) => s + (e.ti || 0) + (e.to || 0), 0),
      lastAt: list[list.length - 1].t,
    };
  });
  byCustomer.sort((a, b) => b.requests - a.requests || b.calls - a.calls);

  const recent = evs
    .slice(-150)
    .reverse()
    .map((e) => ({
      t: e.t,
      feature: e.f,
      engine: e.e,
      model: e.m,
      ms: e.ms,
      ok: e.ok,
      reason: e.st || null,
      tokensIn: e.ti || 0,
      tokensOut: e.to || 0,
      shown: !!e.win,
      guess: !!e.g,
      ownSure: typeof e.gp === 'number' ? e.gp : null,
      ownSawOther: !!e.go,
      request: e.r,
      customer: customerLabel(e.c || null),
    }));

  const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1);
  const groqToday = all.filter((e) => e.e === 'groq' && istDay(e.t) === today).length;
  const extra = overflow.filter((o) => o.day >= from && o.day <= to).reduce((s, o) => s + o.n, 0);

  return {
    range: { from, to, grain, days, keepDays: KEEP_DAYS },
    options,
    totals: {
      requests: reqs.size,
      answered,
      answeredPct: pct(answered, reqs.size),
      customers: new Set(evs.map((e) => e.c).filter(Boolean)).size,
      perDay: Math.round((reqs.size / days) * 10) / 10,
      ...stats(evs),
      countedOnly: extra,
    },
    lens: {
      ...lens,
      ownP50Ms: quantile(
        ownMs.sort((a, b) => a - b),
        0.5,
      ),
    },
    over,
    byFeature: byFeature.sort((a, b) => b.calls - a.calls),
    byModel: byModel.sort((a, b) => b.calls - a.calls),
    errors: errors.slice(0, 30),
    hours,
    topCustomers: byCustomer.slice(0, 50),
    recent,
    services: {
      ownModel: {
        name: OWN_MODEL_NAME,
        id: OWN_MODEL_ID,
        on: lensModelEnabled(),
        ...(() => {
          const s = lensModelStatus();
          return { state: s.state, error: s.error || null };
        })(),
      },
      // LENS_GROQ: may photo search ask Groq when our model is not sure? Off = our model answers
      // every photo by itself.
      lensGroq: lensGroqEnabled(),
      chain: describeAi(),
      groqLimits: latestLimits(),
      groqCallsToday: groqToday,
    },
  };
}

adminAiUsageRouter.get(
  '/ai-usage',
  asyncHandler(async (req, res) => {
    const today = todayISO();
    const from = addDaysISO(today, -KEEP_DAYS);
    const { events, overflow } = eventsBetween(from, today);
    res.json(aiUsageReport(events, overflow, req.query));
  }),
);
