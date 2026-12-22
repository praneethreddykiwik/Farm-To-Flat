/**
 * The admin side of everything asked for in the 17 Nov 2026 business review.
 *
 *   GET    /business/status                    is the OpsRecord table there? (and the SQL if not)
 *
 *   Growth — where customers come from
 *   GET    /growth/promoters                   promoters with their numbers for a date range
 *   POST   /growth/promoters                   add one          PATCH/DELETE /growth/promoters/:code
 *   GET    /growth/referrals                   who invited whom, and what was paid
 *   GET    /growth/settings  PUT …             referral reward, waitlist threshold, "how did you hear"
 *   GET    /growth/waitlist                    waitlist communities + how many are waiting
 *   POST   /growth/waitlist                    pre-load one     PATCH/DELETE /growth/waitlist/:id
 *
 *   Insights — the five Friday questions
 *   GET    /insights?from&to                   acquisition, repeat, routine, promise, offers
 *   GET    /insights/products?from&to          winners and losers
 *   GET    /insights/baskets?from&to           basket breakers: started, not ordered
 *   GET    /insights/customers?from&to&grain&community&tower&channel&lapsedDays  customer analytics
 *   POST   /insights/reminders                 log a reminder   DELETE /insights/reminders/:id
 *   PUT    /insights/capacity/:communityId     orders a community can take per morning
 *   PUT    /insights/delays/:orderId           why a delivery was late   DELETE …
 *
 *   Finance — the full P&L
 *   GET    /finance?from&to                    revenue → gross → net profit, before and after tax
 *   GET    /finance/expenses                   POST, PATCH/DELETE /finance/expenses/:id
 *   POST   /finance/expenses/import            many rows at once (from a spreadsheet)
 *   GET    /finance/settings  PUT …            the tax rate used for "after tax"
 *
 *   Feedback — reviews alongside complaints
 *   GET    /feedback/reviews                   PUT /feedback/reviews/:orderId (reply / hide)
 *
 * Wastage entry lives under /procurement/wastage (procurement.js area) so the buying team can
 * record it; see the end of this file.
 *
 * Everything here is ADMIN or above (deny-by-default in auth.js), except /procurement/wastage which
 * the procurement role can use. Changes to money and settings are written to the audit trail.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, changesNothing, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import { todayISO } from '../../lib/dates.js';
import { recordAction } from '../../lib/audit.js';
import { habitReport } from '../../lib/habit.js';
import { DECISIONS, GROUPS, decideTrial, itemScorecard, startTrial } from '../../lib/scorecard.js';
import { id as newId } from '../../lib/ids.js';
import { listCommunities, getCommunity, getOrder, getProduct } from '../../store.js';
import { getCustomer } from '../../customer-store.js';
import {
  opsStatus,
  listOps,
  getOps,
  putOps,
  removeOps,
  getSettings,
  saveSettings,
} from '../../ops-store.js';
import {
  HEARD_FROM,
  heardFromLabels,
  PROMOTER_CODE_RE,
  isReservedPrefix,
  normaliseCode,
  savePromoter,
} from '../../lib/growth.js';
import {
  acquisition,
  repeat,
  routine,
  promise,
  offers,
  products,
  marketTrend,
  buffer,
  finance,
  rangeOf,
  istDate,
  DELAY_REASONS,
  EXPENSE_CATEGORIES,
} from '../../lib/insights.js';
import { customerAnalytics } from '../../lib/customer-analytics.js';
import { basketBreakers } from '../../lib/basket-breakers.js';
import { reminderEffect } from '../../lib/reminder-effect.js';
import { plannerUsage } from '../../lib/planner-usage.js';
import { CHILD_PORTION_MAX, CHILD_PORTION_MIN } from '../../lib/planner-household.js';
import {
  MANUAL_STORES,
  STORE_LABELS,
  addManualReview,
  listStoreReviews,
  removeManualReview,
  syncStoreReviews,
} from '../../lib/store-reviews.js';
import { funnelTotals, promoterFunnel } from '../../lib/promoter-funnel.js';
import { exitSummary } from '../../lib/exit-reasons.js';
import { currentSourceAnswers } from '../../lib/current-source.js';
import { maskMobile } from '../../lib/customer-history.js';
import { weeklyReport, weeklyExportRows, weekOf } from '../../lib/report.js';
import { listEvents, EVENT_NAMES, track } from '../../lib/events.js';
import { buildWorkbook, sendWorkbook } from '../../lib/xlsx.js';
import {
  SLOT_KEYS,
  reminderAudience,
  reminderSettings,
  reminderTest,
  runReminderSlot,
} from '../../lib/reminders.js';
import { secondOfferConversion, tomorrowBasketConversion } from '../../lib/nudges.js';
import { reminderTestReport } from '../../lib/reminder-test.js';

import { BAG_MAX } from '../../lib/bags.js';
import { REASON_KEY, reasonLabel, usedReasonKeys } from '../../lib/refund-reasons.js';

export const adminBusinessRouter = Router();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-11-19.');
const rupees = z.number().int().min(0).max(1_000_000_000); // paise; up to ₹1 crore
const nameOf = (cid) => {
  const c = cid ? getCustomer(cid) : null;
  return c
    ? { name: c.name || null, mobileMasked: maskMobile(c.mobile) }
    : { name: null, mobileMasked: null };
};

adminBusinessRouter.get(
  '/business/status',
  asyncHandler(async (_req, res) => res.json(await opsStatus())),
);

// ── promoters ───────────────────────────────────────────────────────────────

const PromoterBody = z.object({
  code: z.string().trim().min(3).max(12),
  name: z.string().trim().min(1).max(60),
  stall: z.string().trim().max(60).optional().nullable(),
  communityId: z.string().max(40).optional().nullable(),
  mobile: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number.')
    .optional()
    .nullable()
    .or(z.literal('')),
  active: z.boolean().optional(),
});

/**
 * Stall, mobile and community are needed for every promoter (owner, 8 Dec 2026). The schema above
 * stays loose so each gap can be answered in words, not "Invalid request".
 *
 * `all` checks a whole new promoter. Without it only the boxes that were sent are checked, so a
 * promoter added before this rule can still be switched on and off, but nobody can blank a box.
 * @returns {string|null} what is missing, or null
 */
export function promoterGap(body, { all = false } = {}) {
  const sent = (k) => all || Object.prototype.hasOwnProperty.call(body, k);
  const blank = (v) => v === null || v === undefined || String(v).trim() === '';
  if (sent('stall') && blank(body.stall)) return 'Enter the stall, e.g. Clubhouse gate, Sunday.';
  if (sent('mobile') && blank(body.mobile)) return 'Enter the promoter’s mobile number.';
  if (sent('communityId') && blank(body.communityId)) return 'Choose the community.';
  return null;
}

adminBusinessRouter.get(
  '/growth/promoters',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    const funnel = promoterFunnel(range);
    const promoters = listOps('promoter')
      .map((p) => ({
        code: p.id,
        name: p.name,
        stall: p.stall || null,
        communityId: p.communityId || null,
        communityName: p.communityId ? getCommunity(p.communityId)?.name || null : null,
        mobile: p.mobile || null,
        active: p.active !== false,
        createdAt: p.createdAt || null,
        ...funnel.get(p.id),
      }))
      .sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name));
    res.json({
      range,
      totals: funnelTotals(funnel),
      generatedAt: new Date().toISOString(),
      promoters,
      communities: listCommunities().map((c) => ({ id: c.id, name: c.name })),
    });
  }),
);

adminBusinessRouter.post(
  '/growth/promoters',
  validateBody(PromoterBody),
  asyncHandler(async (req, res) => {
    const code = normaliseCode(req.body.code);
    if (!PROMOTER_CODE_RE.test(code))
      throw fail(422, 'VALIDATION', 'A code is 3–12 letters or digits, e.g. RAVI01.');
    if (isReservedPrefix(code))
      throw fail(
        422,
        'VALIDATION',
        'Codes starting with NB are reserved for customer invite codes.',
      );
    if (getOps('promoter', code) || getOps('refCode', code))
      throw fail(409, 'CONFLICT', `The code ${code} is already in use.`);
    const gap = promoterGap(req.body, { all: true });
    if (gap) throw fail(422, 'VALIDATION', gap);
    if (!getCommunity(req.body.communityId))
      throw fail(422, 'VALIDATION', 'That community does not exist.');
    const saved = await savePromoter(code, req.body);
    await recordAction({
      staff: req.staff,
      action: 'PROMOTER_ADDED',
      target: code,
      details: { name: saved.name },
    });
    res.status(201).json({ promoter: { code, ...saved } });
  }),
);

adminBusinessRouter.patch(
  '/growth/promoters/:code',
  validateBody(PromoterBody.partial().omit({ code: true })),
  asyncHandler(async (req, res) => {
    const code = normaliseCode(req.params.code);
    const cur = getOps('promoter', code);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No promoter with that code.');
    const gap = promoterGap(req.body);
    if (gap) throw fail(422, 'VALIDATION', gap);
    if (req.body.communityId && !getCommunity(req.body.communityId))
      throw fail(422, 'VALIDATION', 'That community does not exist.');
    // Save on a form nobody altered is not an edit: no write, no line in the audit trail
    // (the rule from the order-source save, applied here in the sweep of 8 Dec 2026).
    if (changesNothing(cur, req.body))
      return res.json({ promoter: { code, ...cur }, unchanged: true });
    const saved = await savePromoter(code, {
      ...cur,
      ...req.body,
      mobile: req.body.mobile ?? cur.mobile ?? null,
    });
    await recordAction({
      staff: req.staff,
      action: 'PROMOTER_UPDATED',
      target: code,
      details: req.body,
    });
    res.json({ promoter: { code, ...saved } });
  }),
);

adminBusinessRouter.delete(
  '/growth/promoters/:code',
  asyncHandler(async (req, res) => {
    const code = normaliseCode(req.params.code);
    if (!getOps('promoter', code)) throw fail(404, 'NOT_FOUND', 'No promoter with that code.');
    // Orders already credited keep their credit in the numbers; a deleted code just stops working.
    await removeOps('promoter', code);
    await recordAction({ staff: req.staff, action: 'PROMOTER_DELETED', target: code });
    res.json({ ok: true });
  }),
);

// ── referrals + growth settings ──────────────────────────────────────────────

adminBusinessRouter.get(
  '/growth/referrals',
  asyncHandler(async (_req, res) => {
    const list = listOps('referral')
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .map((r) => ({
        id: r.id,
        status: r.status,
        reason: r.reason || null,
        orderNumber: r.orderNumber || null,
        at: r.at,
        settledAt: r.settledAt || null,
        paidPaise: String(r.paidPaise || 0),
        welcomePaise: String(r.welcomePaise || 0),
        inviter: nameOf(r.referrerId),
        invited: nameOf(r.refereeId),
      }));
    const paid = list.filter((r) => r.status === 'REWARDED');
    res.json({
      referrals: list,
      totals: {
        invites: list.length,
        pending: list.filter((r) => r.status === 'PENDING').length,
        rewarded: paid.length,
        paidPaise: String(
          paid.reduce((n, r) => n + Number(r.paidPaise) + Number(r.welcomePaise), 0),
        ),
      },
    });
  }),
);

const GrowthSettingsBody = z.object({
  referralEnabled: z.boolean().optional(),
  referrerRewardPaise: z.number().int().min(0).max(100000).optional(),
  refereeRewardPaise: z.number().int().min(0).max(100000).optional(),
  referralMonthlyCap: z.number().int().min(1).max(500).optional(),
  waitlistOpenAt: z.number().int().min(1).max(10000).optional(),
  askHeardFrom: z.boolean().optional(),
  mobileReferral: z.boolean().optional(),
  // The invited household's first order must reach this (₹300 in the approved offer; 0 = none).
  referralMinOrderPaise: z.number().int().min(0).max(1_000_000).optional(),
});

adminBusinessRouter.get(
  '/growth/settings',
  asyncHandler(async (_req, res) =>
    res.json({ settings: getSettings('growth'), heardFrom: HEARD_FROM }),
  ),
);

adminBusinessRouter.put(
  '/growth/settings',
  validateBody(GrowthSettingsBody),
  asyncHandler(async (req, res) => {
    const current = getSettings('growth');
    if (changesNothing(current, req.body)) return res.json({ settings: current, unchanged: true });
    const settings = await saveSettings('growth', req.body);
    await recordAction({ staff: req.staff, action: 'GROWTH_SETTINGS_CHANGED', details: req.body });
    res.json({ settings });
  }),
);

// ── waitlist communities ─────────────────────────────────────────────────────

export const WAITLIST_STATUS = ['WAITLIST', 'REQUESTED', 'OPENED', 'DECLINED'];

const WaitlistBody = z.object({
  name: z.string().trim().min(2).max(80),
  area: z.string().trim().max(80).optional().nullable(),
  towers: z.number().int().min(0).max(500).optional().nullable(),
  flats: z.number().int().min(0).max(100000).optional().nullable(),
  distanceKm: z.number().min(0).max(100).optional().nullable(),
  note: z.string().trim().max(300).optional().nullable(),
  status: z.enum(/** @type {[string, ...string[]]} */ (WAITLIST_STATUS)).optional(),
  communityId: z.string().max(40).optional().nullable(),
});

function waitlistView(w, threshold) {
  const joins = listOps('waitlistJoin').filter((j) => j.waitlistId === w.id);
  return {
    id: w.id,
    name: w.name,
    area: w.area || null,
    towers: w.towers ?? null,
    flats: w.flats ?? null,
    distanceKm: w.distanceKm ?? null,
    note: w.note || null,
    status: w.status || 'WAITLIST',
    source: w.source || 'ADMIN',
    requestedBy: w.requestedBy ? nameOf(w.requestedBy) : null,
    communityId: w.communityId || null,
    createdAt: w.createdAt || null,
    waiting: joins.length,
    threshold,
    progressPct: Math.min(100, Math.round((joins.length / Math.max(1, threshold)) * 100)),
  };
}

adminBusinessRouter.get(
  '/growth/waitlist',
  asyncHandler(async (_req, res) => {
    const threshold = getSettings('growth').waitlistOpenAt;
    const list = listOps('waitlist')
      .map((w) => waitlistView(w, threshold))
      .sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
    res.json({ waitlist: list, threshold });
  }),
);

adminBusinessRouter.post(
  '/growth/waitlist',
  validateBody(WaitlistBody),
  asyncHandler(async (req, res) => {
    const clash = listOps('waitlist').find(
      (w) => w.name.trim().toLowerCase() === req.body.name.trim().toLowerCase(),
    );
    if (clash) throw fail(409, 'CONFLICT', `${clash.name} is already on the list.`);
    const wid = newId('wl', 8);
    const saved = await putOps('waitlist', wid, {
      ...req.body,
      status: req.body.status || 'WAITLIST',
      source: 'ADMIN',
      createdAt: new Date().toISOString(),
    });
    await recordAction({
      staff: req.staff,
      action: 'WAITLIST_ADDED',
      target: wid,
      details: { name: saved.name },
    });
    res.status(201).json({ community: waitlistView(saved, getSettings('growth').waitlistOpenAt) });
  }),
);

adminBusinessRouter.patch(
  '/growth/waitlist/:id',
  validateBody(WaitlistBody.partial()),
  asyncHandler(async (req, res) => {
    const cur = getOps('waitlist', req.params.id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'Not on the waitlist.');
    if (req.body.communityId && !getCommunity(req.body.communityId))
      throw fail(422, 'VALIDATION', 'That community does not exist.');
    if (changesNothing(cur, req.body))
      return res.json({
        community: waitlistView(cur, getSettings('growth').waitlistOpenAt),
        unchanged: true,
      });
    const saved = await putOps('waitlist', cur.id, {
      ...cur,
      ...req.body,
      updatedAt: new Date().toISOString(),
    });
    await recordAction({
      staff: req.staff,
      action: 'WAITLIST_UPDATED',
      target: cur.id,
      details: req.body,
    });
    res.json({ community: waitlistView(saved, getSettings('growth').waitlistOpenAt) });
  }),
);

adminBusinessRouter.delete(
  '/growth/waitlist/:id',
  asyncHandler(async (req, res) => {
    const cur = getOps('waitlist', req.params.id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'Not on the waitlist.');
    for (const j of listOps('waitlistJoin').filter((x) => x.waitlistId === cur.id))
      await removeOps('waitlistJoin', j.id);
    await removeOps('waitlist', cur.id);
    await recordAction({
      staff: req.staff,
      action: 'WAITLIST_DELETED',
      target: cur.id,
      details: { name: cur.name },
    });
    res.json({ ok: true });
  }),
);

// ── insights ────────────────────────────────────────────────────────────────

adminBusinessRouter.get(
  '/insights',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    res.json({
      range,
      acquisition: acquisition(range),
      repeat: repeat(range),
      routine: { ...routine(range), effect: reminderEffect(range) },
      promise: promise(range),
      offers: offers(range),
      planner: plannerUsage(range),
      // D3 and D4 (Build List rows 9 and 10)
      habit: {
        tomorrowBasket: tomorrowBasketConversion(range),
        secondOffer: secondOfferConversion(range),
        // D5 (WP-9): reminder design A against B.
        reminderTest: { ...reminderTest(), ...reminderTestReport(range) },
      },
      delayReasons: DELAY_REASONS,
      generatedAt: new Date().toISOString(),
    });
  }),
);

// Customer analytics (tracking brief v14 §05): households, cohorts, frequency, lifecycle, baskets,
// timing, products, places, sources, app use and ratings — any range, cut by community, tower and
// source. Aggregates and customer keys only: no names, mobiles or flats.
adminBusinessRouter.get(
  '/insights/customers',
  asyncHandler(async (req, res) => res.json(customerAnalytics(req.query))),
);

// Basket breakers (App Build List item 37): baskets started and not ordered. Aggregates only.
adminBusinessRouter.get(
  '/insights/baskets',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    res.json({ range, ...basketBreakers(range) });
  }),
);

adminBusinessRouter.get(
  '/insights/products',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    res.json({ range, ...products(range) });
  }),
);

// Market Desk trend (21 Dec 2026): what is selling and how price & cost have moved over a range.
adminBusinessRouter.get(
  '/insights/market-trend',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    res.json({ range, ...marketTrend(range) });
  }),
);

// Rapture7 WP-14: the item scorecard, and trials with a recorded decision.
adminBusinessRouter.get(
  '/insights/scorecard',
  asyncHandler(async (req, res) => res.json(itemScorecard(rangeOf(req.query)))),
);
adminBusinessRouter.post(
  '/products/:id/trial',
  validateBody(
    z.object({
      decision: z.enum(/** @type {[string, ...string[]]} */ (DECISIONS)).optional(),
      note: z.string().trim().max(200).optional().nullable(),
    }),
  ),
  asyncHandler(async (req, res) => {
    if (!getProduct(req.params.id)) throw fail(404, 'NOT_FOUND', 'Product not found');
    const by = req.staff?.email || null;
    if (!req.body.decision) {
      const r = await startTrial(req.params.id, { by });
      if (r.started)
        await recordAction({
          staff: req.staff,
          action: 'ITEM_TRIAL_STARTED',
          target: req.params.id,
          details: { weeks: r.trial.weeks },
        });
      return res.status(r.started ? 201 : 200).json(r);
    }
    const trial = await decideTrial(req.params.id, {
      decision: req.body.decision,
      note: req.body.note,
      by,
    });
    if (!trial) throw fail(409, 'NO_TRIAL', 'Start a trial for this item first.');
    await recordAction({
      staff: req.staff,
      action: 'ITEM_TRIAL_DECIDED',
      target: req.params.id,
      details: { decision: req.body.decision },
    });
    res.json({ trial });
  }),
);

const ReminderBody = z.object({
  at: z.string().datetime({ offset: true }).optional(),
  channel: z.enum(['WHATSAPP', 'PUSH', 'SMS', 'BROADCAST', 'OTHER']),
  communityId: z.string().max(40).optional().nullable(),
  note: z.string().trim().max(200).optional().nullable(),
});

adminBusinessRouter.post(
  '/insights/reminders',
  validateBody(ReminderBody),
  asyncHandler(async (req, res) => {
    if (req.body.communityId && !getCommunity(req.body.communityId))
      throw fail(422, 'VALIDATION', 'That community does not exist.');
    const rid = newId('rem', 8);
    const saved = await putOps('reminder', rid, {
      at: req.body.at ? new Date(req.body.at).toISOString() : new Date().toISOString(),
      channel: req.body.channel,
      communityId: req.body.communityId || null,
      note: req.body.note || null,
      by: req.staff?.email || req.staff?.name || 'admin',
    });
    res.status(201).json({ reminder: saved });
  }),
);

adminBusinessRouter.delete(
  '/insights/reminders/:id',
  asyncHandler(async (req, res) => {
    if (!getOps('reminder', req.params.id)) throw fail(404, 'NOT_FOUND', 'No such reminder.');
    await removeOps('reminder', req.params.id);
    res.json({ ok: true });
  }),
);

// Rapture7 WP-15: the habit report, and flats per community and tower (for share of flats).
adminBusinessRouter.get(
  '/insights/habit',
  asyncHandler(async (req, res) =>
    res.json(
      habitReport(rangeOf(req.query), {
        communityId: req.query.communityId ? String(req.query.communityId) : undefined,
        noOrderDays: Number(req.query.noOrderDays) || undefined,
        filter: ['firstNoSecond', 'quiet'].includes(String(req.query.filter))
          ? /** @type {any} */ (String(req.query.filter))
          : '',
      }),
    ),
  ),
);
adminBusinessRouter.put(
  '/insights/flats/:communityId',
  validateBody(
    z.object({
      flats: z.number().int().min(0).max(100000).nullable().optional(),
      towers: z
        .record(z.string().trim().min(1).max(40), z.number().int().min(0).max(10000))
        .optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const c = getCommunity(req.params.communityId);
    if (!c) throw fail(404, 'NOT_FOUND', 'No such community.');
    const cur = getOps('communityMeta', c.id) || {};
    const next = { ...cur };
    if (req.body.flats !== undefined) next.flats = req.body.flats;
    if (req.body.towers) {
      if (Object.keys(req.body.towers).length > 200)
        throw fail(422, 'VALIDATION', 'At most 200 towers.');
      next.towers = req.body.towers;
    }
    const saved = await putOps('communityMeta', c.id, next);
    await recordAction({
      staff: req.staff,
      action: 'FLATS_SET',
      target: c.id,
      details: { flats: saved.flats ?? null, towers: Object.keys(saved.towers || {}).length },
    });
    res.json({ communityId: c.id, flats: saved.flats ?? null, towers: saved.towers || {} });
  }),
);

adminBusinessRouter.put(
  '/insights/capacity/:communityId',
  validateBody(z.object({ capacity: z.number().int().min(0).max(100000).nullable() })),
  asyncHandler(async (req, res) => {
    const c = getCommunity(req.params.communityId);
    if (!c) throw fail(404, 'NOT_FOUND', 'No such community.');
    const cur = getOps('communityMeta', c.id) || {};
    const saved = await putOps('communityMeta', c.id, { ...cur, capacity: req.body.capacity });
    res.json({ communityId: c.id, capacity: saved.capacity ?? null });
  }),
);

adminBusinessRouter.put(
  '/insights/delays/:orderId',
  validateBody(
    z.object({
      reason: z.enum(/** @type {[string, ...string[]]} */ (Object.keys(DELAY_REASONS))),
      note: z.string().trim().max(200).optional().nullable(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const o = getOrder(req.params.orderId);
    if (!o) throw fail(404, 'NOT_FOUND', 'Order not found.');
    const saved = await putOps('delay', o.id, {
      orderNumber: o.orderNumber,
      reason: req.body.reason,
      note: req.body.note || null,
      by: req.staff?.email || 'admin',
      at: new Date().toISOString(),
    });
    res.json({ delay: saved });
  }),
);

adminBusinessRouter.delete(
  '/insights/delays/:orderId',
  asyncHandler(async (req, res) => {
    await removeOps('delay', req.params.orderId);
    res.json({ ok: true });
  }),
);

// ── finance ─────────────────────────────────────────────────────────────────

const ExpenseBody = z.object({
  date: isoDate,
  category: z.enum(/** @type {[string, ...string[]]} */ (Object.keys(EXPENSE_CATEGORIES))),
  kind: z.enum(['FIXED', 'VARIABLE']),
  amountPaise: rupees.refine((n) => n > 0, 'Enter an amount above zero.'),
  recurring: z.enum(['NONE', 'MONTHLY']).optional(),
  endDate: isoDate.optional().nullable(),
  note: z.string().trim().max(200).optional().nullable(),
  vendor: z.string().trim().max(80).optional().nullable(),
});

const expenseView = (e) => ({
  id: e.id,
  date: e.date,
  category: e.category,
  categoryLabel: EXPENSE_CATEGORIES[e.category] || e.category,
  kind: e.kind,
  amountPaise: String(e.amountPaise),
  recurring: e.recurring || 'NONE',
  endDate: e.endDate || null,
  note: e.note || null,
  vendor: e.vendor || null,
  createdBy: e.createdBy || null,
  createdAt: e.createdAt || null,
});

adminBusinessRouter.get(
  '/finance',
  asyncHandler(async (req, res) => res.json(finance(rangeOf(req.query)))),
);

adminBusinessRouter.get(
  '/finance/expenses',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    const all = req.query.all === '1';
    const list = listOps('expense')
      .filter(
        (e) => all || e.recurring === 'MONTHLY' || (e.date >= range.from && e.date <= range.to),
      )
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .map(expenseView);
    res.json({ range, expenses: list, categories: EXPENSE_CATEGORIES });
  }),
);

/** The weekly export's "Guide" sheet: every column a reader meets, in plain words. */
const WEEKLY_GUIDE = [
  {
    column: 'household',
    meaning:
      'A private code for one customer account, like h_778319deca4c. The same customer has the same code every week, so you can follow them from week to week (first order, repeat orders) without the file holding a name, phone number or flat. Only our server can turn a code back into a person; to look someone up, send us the code.',
  },
  {
    column: 'order_nth',
    meaning: "1 = this household's first order ever, 2 = their second, and so on.",
  },
  {
    column: 'placed_at',
    meaning: 'When the order was placed: date and time, India time.',
  },
  { column: 'delivery_date', meaning: 'The day the order is (or was) delivered.' },
  {
    column: 'delivered_at',
    meaning: 'When it was handed over at the door, India time. Empty until delivered.',
  },
  {
    column: 'order_value / total',
    meaning:
      'order_value is the items before any discount or fee; total is what the customer paid, in rupees.',
  },
  {
    column: 'source_tag / promoter_id / referred',
    meaning:
      "Where the order came from: the tagged link or counter it arrived through, the promoter code used, and whether a neighbour's invite was used (yes / no).",
  },
  {
    column: 'on_time',
    meaning: 'For a delivered order: true if it arrived inside its delivery window.',
  },
  {
    column: 'bags_out / bags_returned',
    meaning: 'Reusable bags left with the household and bags they gave back, at that delivery.',
  },
  {
    column: 'referrer_id',
    meaning:
      'Customers sheet: the household code of the neighbour who invited this household, if any.',
  },
  {
    column: 'order_count',
    meaning: "Customers sheet: how many of the household's orders have been delivered.",
  },
  {
    column: 'at (Events sheet)',
    meaning:
      'When the event happened, India time. properties holds the details the event was recorded with.',
  },
];

// The list as a spreadsheet — the same rows the page shows for the same range. Until this existed
// the only download on the page was the import TEMPLATE, whose two example rows were taken for the
// operator's own data (tracker 4 Dec 2026, #13).

/** "Mon 2 Nov 2026" for a stored YYYY-MM-DD date. */
const dayInWords = (iso) =>
  new Date(`${iso}T00:00:00Z`)
    .toLocaleDateString('en-IN', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    })
    .replace(/,/g, '');
/** The moment a file was made, as the clock in India read it. */
const nowInIndia = () =>
  new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

adminBusinessRouter.get(
  '/finance/expenses/export.xlsx',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    const all = req.query.all === '1';
    const rows = listOps('expense')
      .filter(
        (e) => all || e.recurring === 'MONTHLY' || (e.date >= range.from && e.date <= range.to),
      )
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .map(expenseView)
      .map((e) => ({
        date: e.date,
        category: e.categoryLabel,
        kind: e.kind === 'FIXED' ? 'Fixed' : 'Variable',
        amount: Number(e.amountPaise) / 100,
        repeats: e.recurring === 'MONTHLY' ? 'Monthly' : 'One-off',
        endDate: e.endDate || '',
        vendor: e.vendor || '',
        note: e.note || '',
      }));
    const buf = await buildWorkbook(
      [
        {
          name: 'Expenses',
          columns: [
            { header: 'Date', key: 'date', width: 14 },
            { header: 'Category', key: 'category', width: 26 },
            { header: 'Kind', key: 'kind', width: 12 },
            { header: 'Amount (₹)', key: 'amount', width: 16, money: true },
            { header: 'Repeats', key: 'repeats', width: 12 },
            { header: 'Ends on', key: 'endDate', width: 14 },
            { header: 'Vendor', key: 'vendor', width: 36 },
            { header: 'Note', key: 'note', width: 60 },
          ],
          rows,
        },
        // Which dates this file covers and when it was made, inside the file. They were only in
        // the file name and the workbook's hidden title — the first things lost when a file is
        // renamed or forwarded (the weekly report's fault of 4 Dec, found again here on 8 Dec).
        {
          name: 'About this file',
          filter: false,
          columns: [
            { header: 'Field', key: 'k', width: 22 },
            { header: 'Value', key: 'v', width: 60 },
          ],
          rows: [
            {
              k: 'Period',
              v: all
                ? 'Every expense on record'
                : `${dayInWords(range.from)} to ${dayInWords(range.to)}`,
            },
            ...(all
              ? []
              : [{ k: 'Also listed', v: 'Monthly repeating expenses, whenever they started' }]),
            { k: 'Downloaded on', v: `${nowInIndia()} (India time)` },
            { k: 'Expenses listed', v: rows.length },
          ],
        },
      ],
      { title: all ? 'Fooducia expenses (all)' : `Fooducia expenses ${range.from} to ${range.to}` },
    );
    await recordAction({
      staff: req.staff,
      action: 'EXPENSES_EXPORTED',
      details: { rows: rows.length, ...(all ? { all: true } : range) },
    });
    sendWorkbook(
      res,
      buf,
      `fooducia-expenses-${all ? 'all' : `${range.from}-to-${range.to}`}.xlsx`,
    );
  }),
);

async function saveExpense(eid, body, staff, prev = null) {
  if (body.endDate && body.endDate < body.date)
    throw fail(422, 'VALIDATION', 'The end date is before the start date.');
  return putOps('expense', eid, {
    ...(prev || {}),
    ...body,
    recurring: body.recurring || prev?.recurring || 'NONE',
    createdBy: prev?.createdBy || staff?.email || 'admin',
    createdAt: prev?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

adminBusinessRouter.post(
  '/finance/expenses',
  validateBody(ExpenseBody),
  asyncHandler(async (req, res) => {
    const eid = newId('exp', 8);
    const saved = await saveExpense(eid, req.body, req.staff);
    await recordAction({
      staff: req.staff,
      action: 'EXPENSE_ADDED',
      target: eid,
      details: { amountPaise: req.body.amountPaise, category: req.body.category },
    });
    res.status(201).json({ expense: expenseView(saved) });
  }),
);

adminBusinessRouter.patch(
  '/finance/expenses/:id',
  validateBody(ExpenseBody.partial()),
  asyncHandler(async (req, res) => {
    const cur = getOps('expense', req.params.id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No such expense.');
    // Nothing altered: the row keeps its "last updated" time and the trail gains nothing.
    if (changesNothing({ ...cur, amountPaise: Number(cur.amountPaise) }, req.body))
      return res.json({ expense: expenseView(cur), unchanged: true });
    const merged = { ...cur, ...req.body };
    const check = ExpenseBody.safeParse({ ...merged, amountPaise: Number(merged.amountPaise) });
    if (!check.success)
      // With the issues attached, as validateBody attaches them, so the console can name the
      // box that is wrong instead of repeating a sentence with no field in it.
      throw fail(
        422,
        'VALIDATION',
        check.error.issues[0]?.message || 'Check the expense.',
        check.error.issues,
      );
    const saved = await saveExpense(cur.id, merged, req.staff, cur);
    await recordAction({
      staff: req.staff,
      action: 'EXPENSE_UPDATED',
      target: cur.id,
      details: req.body,
    });
    res.json({ expense: expenseView(saved) });
  }),
);

adminBusinessRouter.delete(
  '/finance/expenses/:id',
  asyncHandler(async (req, res) => {
    const cur = getOps('expense', req.params.id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No such expense.');
    await removeOps('expense', cur.id);
    await recordAction({
      staff: req.staff,
      action: 'EXPENSE_DELETED',
      target: cur.id,
      details: { amountPaise: cur.amountPaise },
    });
    res.json({ ok: true });
  }),
);

adminBusinessRouter.post(
  '/finance/expenses/import',
  validateBody(z.object({ rows: z.array(ExpenseBody).min(1).max(500) })),
  asyncHandler(async (req, res) => {
    const saved = [];
    for (const row of req.body.rows)
      saved.push(expenseView(await saveExpense(newId('exp', 8), row, req.staff)));
    await recordAction({
      staff: req.staff,
      action: 'EXPENSES_IMPORTED',
      details: { rows: saved.length },
    });
    res.status(201).json({ imported: saved.length, expenses: saved });
  }),
);

adminBusinessRouter.get(
  '/finance/settings',
  asyncHandler(async (_req, res) => res.json({ settings: getSettings('finance') })),
);

adminBusinessRouter.put(
  '/finance/settings',
  validateBody(z.object({ incomeTaxPct: z.number().min(0).max(60) })),
  asyncHandler(async (req, res) => {
    const current = getSettings('finance');
    if (changesNothing(current, req.body)) return res.json({ settings: current, unchanged: true });
    const settings = await saveSettings('finance', req.body);
    await recordAction({ staff: req.staff, action: 'FINANCE_SETTINGS_CHANGED', details: req.body });
    res.json({ settings });
  }),
);

// ── buffer & wastage (procurement role may use these) ───────────────────────

adminBusinessRouter.get(
  '/procurement/wastage',
  asyncHandler(async (req, res) =>
    res.json({ range: rangeOf(req.query), ...buffer(rangeOf(req.query)) }),
  ),
);

adminBusinessRouter.put(
  '/procurement/wastage/:date/:productId',
  validateBody(
    z.object({
      usedQty: z.number().min(0).max(100000),
      wastedQty: z.number().min(0).max(100000),
      note: z.string().trim().max(200).optional().nullable(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const { date, productId } = req.params;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw fail(422, 'VALIDATION', 'Bad date.');
    if (!getProduct(productId)) throw fail(404, 'NOT_FOUND', 'No such product.');
    const saved = await putOps('wastage', `${date}:${productId}`, {
      date,
      productId,
      usedQty: req.body.usedQty,
      wastedQty: req.body.wastedQty,
      note: req.body.note || null,
      by: req.staff?.email || req.staff?.name || 'staff',
      at: new Date().toISOString(),
    });
    track('wastage_recorded', {
      date,
      product_id: productId,
      used_qty: req.body.usedQty,
      wasted_qty: req.body.wastedQty,
    });
    res.json({ wastage: saved });
  }),
);

adminBusinessRouter.delete(
  '/procurement/wastage/:date/:productId',
  asyncHandler(async (req, res) => {
    await removeOps('wastage', `${req.params.date}:${req.params.productId}`);
    res.json({ ok: true });
  }),
);

// ── reviews ─────────────────────────────────────────────────────────────────

const reviewView = (r) => {
  const o = getOrder(r.id);
  return {
    orderId: r.id,
    orderNumber: o?.orderNumber || r.orderNumber || null,
    communityName: o?.address?.communityName || null,
    rating: r.rating,
    comment: r.comment || null,
    tags: r.tags || [],
    at: r.at,
    reply: r.reply || null,
    repliedAt: r.repliedAt || null,
    repliedBy: r.repliedBy || null,
    hidden: !!r.hidden,
    customer: nameOf(r.customerId),
  };
};

adminBusinessRouter.get(
  '/feedback/reviews',
  asyncHandler(async (req, res) => {
    let list = listOps('review').sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const rating = Number(req.query.rating);
    if (rating >= 1 && rating <= 5) list = list.filter((r) => r.rating === rating);
    if (req.query.unreplied === '1') list = list.filter((r) => !r.reply);
    const all = listOps('review');
    const avg = all.length
      ? Math.round((all.reduce((n, r) => n + r.rating, 0) / all.length) * 10) / 10
      : null;
    res.json({
      reviews: list.map(reviewView),
      totals: {
        count: all.length,
        average: avg,
        unreplied: all.filter((r) => !r.reply).length,
        byRating: [5, 4, 3, 2, 1].map((n) => ({
          rating: n,
          count: all.filter((r) => r.rating === n).length,
        })),
      },
    });
  }),
);

adminBusinessRouter.put(
  '/feedback/reviews/:orderId',
  validateBody(
    z.object({
      reply: z.string().trim().max(500).optional().nullable(),
      hidden: z.boolean().optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const cur = getOps('review', req.params.orderId);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No review on that order.');
    // The same reply sent again is not a new reply: it keeps the time it was written and the
    // name of who wrote it. Nothing altered at all: nothing saved.
    const sameReply =
      req.body.reply === undefined || (cur.reply || null) === (req.body.reply || null);
    const sameHidden = req.body.hidden === undefined || !!cur.hidden === req.body.hidden;
    if (sameReply && sameHidden) return res.json({ review: reviewView(cur), unchanged: true });
    const next = { ...cur };
    if (!sameReply) {
      next.reply = req.body.reply || null;
      next.repliedAt = req.body.reply ? new Date().toISOString() : null;
      next.repliedBy = req.body.reply
        ? req.staff?.email || req.staff?.name || 'Fooducia team'
        : null;
    }
    if (req.body.hidden !== undefined) next.hidden = req.body.hidden;
    const saved = await putOps('review', cur.id, next);
    res.json({ review: reviewView(saved) });
  }),
);

// Reviews published elsewhere (lib/store-reviews.js): the App Store, Google Play, or typed in.
adminBusinessRouter.get(
  '/feedback/store-reviews',
  asyncHandler(async (req, res) => {
    const rating = Number(req.query.rating);
    res.json(
      listStoreReviews({
        store: STORE_LABELS[String(req.query.store)] ? String(req.query.store) : null,
        rating: rating >= 1 && rating <= 5 ? rating : null,
      }),
    );
  }),
);

let lastManualSync = 0;
adminBusinessRouter.post(
  '/feedback/store-reviews/sync',
  asyncHandler(async (_req, res) => {
    if (Date.now() - lastManualSync < 30e3)
      throw fail(429, 'RATE_LIMITED', 'Just checked. Try again in half a minute.');
    lastManualSync = Date.now();
    res.json({ result: await syncStoreReviews() });
  }),
);

adminBusinessRouter.post(
  '/feedback/store-reviews',
  validateBody(
    z.object({
      store: z.enum(/** @type {[string, ...string[]]} */ (MANUAL_STORES)),
      rating: z.number().int().min(1).max(5),
      body: z.string().trim().min(1).max(2000),
      author: z.string().trim().max(80).optional().nullable(),
      url: z
        .string()
        .trim()
        .max(500)
        .regex(/^https:\/\//, 'A link must start with https://')
        .optional()
        .nullable()
        .or(z.literal('')),
      at: z.string().datetime({ offset: true }).optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const by = req.staff?.email || req.staff?.name || 'Fooducia team';
    res.status(201).json({ review: await addManualReview(req.body, by) });
  }),
);

adminBusinessRouter.delete(
  '/feedback/store-reviews/:id',
  asyncHandler(async (req, res) => {
    if (!(await removeManualReview(req.params.id)))
      throw fail(404, 'NOT_FOUND', 'Only a review added by hand can be removed.');
    await recordAction({ staff: req.staff, action: 'STORE_REVIEW_REMOVED', target: req.params.id });
    res.json({ ok: true });
  }),
);

/** Why customers delete their account (lib/exit-reasons.js). Counts and words, never who. */
adminBusinessRouter.get(
  '/feedback/exits',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    res.json({ range, ...exitSummary(range, istDate) });
  }),
);

/** Admin view of one order's source, for the order drawer. */
adminBusinessRouter.get(
  '/orders/:id/source',
  asyncHandler(async (req, res) => {
    const o = getOrder(req.params.id);
    if (!o) throw fail(404, 'NOT_FOUND', 'Order not found.');
    const attr = o.customerId ? getOps('attribution', o.customerId) : null;
    res.json({
      promoterCode: getOps('orderAttr', o.id)?.promoterCode || null,
      heardFrom: attr?.heardFrom ? heardFromLabels()[attr.heardFrom] || attr.heardFrom : null,
      heardFromKey: attr?.heardFrom || null,
      isFirstOrder: !!(attr && attr.firstOrderId === o.id),
      invitedBy: attr?.referrerId ? nameOf(attr.referrerId) : null,
      review: getOps('review', o.id) ? reviewView(getOps('review', o.id)) : null,
    });
  }),
);

// ── Rapture7 tracking brief (19 Nov 2026) ───────────────────────────────────

// Counter sessions — a stall at a community, with its time window and the promoters on it. The
// report counts first orders placed during a session (in that community, or with one of its
// promoters' codes) as assisted by it.
const SessionBody = z.object({
  communityId: z.string().max(40),
  date: isoDate,
  start: z.string().regex(/^\d{2}:\d{2}$/, 'Use a time like 17:00.'),
  end: z.string().regex(/^\d{2}:\d{2}$/, 'Use a time like 20:00.'),
  promoterCodes: z.array(z.string().trim().max(12)).max(10).optional(),
  note: z.string().trim().max(200).optional().nullable(),
  // WP-15: what the session cost (stall, promoters' pay, printing), in paise.
  costPaise: z.number().int().min(0).max(10_000_000).optional().nullable(),
});

const sessionView = (s) => ({
  id: s.id,
  communityId: s.communityId,
  communityName: getCommunity(s.communityId)?.name || s.communityId,
  date: s.date,
  start: s.start,
  end: s.end,
  promoterCodes: s.promoterCodes || [],
  note: s.note || null,
  costPaise: s.costPaise == null ? null : String(s.costPaise),
});

adminBusinessRouter.get(
  '/growth/counter-sessions',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    const list = listOps('counterSession')
      .filter((s) => req.query.all === '1' || (s.date >= range.from && s.date <= range.to))
      .sort((a, b) => (a.date === b.date ? (a.start < b.start ? 1 : -1) : a.date < b.date ? 1 : -1))
      .map(sessionView);
    res.json({ range, sessions: list });
  }),
);

async function saveSession(sid, body, prev = null) {
  if (!getCommunity(body.communityId))
    throw fail(422, 'VALIDATION', 'That community does not exist.');
  if (body.end <= body.start)
    throw fail(422, 'VALIDATION', 'The session must end after it starts.');
  const codes = (body.promoterCodes || []).map(normaliseCode).filter(Boolean);
  for (const c of codes)
    if (!getOps('promoter', c)) throw fail(422, 'VALIDATION', `No promoter with the code ${c}.`);
  return putOps('counterSession', sid, {
    ...(prev || {}),
    ...body,
    promoterCodes: codes,
    updatedAt: new Date().toISOString(),
  });
}

adminBusinessRouter.post(
  '/growth/counter-sessions',
  validateBody(SessionBody),
  asyncHandler(async (req, res) => {
    const saved = await saveSession(newId('cs', 8), req.body);
    res.status(201).json({ session: sessionView(saved) });
  }),
);

adminBusinessRouter.patch(
  '/growth/counter-sessions/:id',
  validateBody(SessionBody.partial()),
  asyncHandler(async (req, res) => {
    const cur = getOps('counterSession', req.params.id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No such session.');
    const saved = await saveSession(cur.id, { ...cur, ...req.body }, cur);
    res.json({ session: sessionView(saved) });
  }),
);

adminBusinessRouter.delete(
  '/growth/counter-sessions/:id',
  asyncHandler(async (req, res) => {
    if (!getOps('counterSession', req.params.id)) throw fail(404, 'NOT_FOUND', 'No such session.');
    await removeOps('counterSession', req.params.id);
    res.json({ ok: true });
  }),
);

// Settings documents the brief adds: the launch offer (pending approval → off), the 5 PM reminder,
// and the capacity the report measures mornings against.
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 13:00.');
const SETTINGS_SCHEMAS = {
  launchOffer: z.object({
    enabled: z.boolean().optional(),
    startDate: isoDate.optional(),
    endDate: isoDate.optional(),
    // Per community: its own launch date; the offer runs `windowWeeks` weeks from it (row 17).
    communityStartDates: z.record(z.string().min(1).max(40), isoDate).optional(),
    windowWeeks: z.number().int().min(1).max(52).optional(),
    firstOrderPct: z.number().min(0).max(50).optional(),
    secondOrderWithinDays: z.number().int().min(1).max(60).optional(),
    secondOrderThresholdPaise: z.number().int().min(0).max(10_000_000).optional(),
    secondOrderPct: z.number().min(0).max(50).optional(),
    secondOrderCapPaise: z.number().int().min(0).max(1_000_000).optional(),
    secondOrderLowPct: z.number().min(0).max(50).optional(),
    freeItemEnabled: z.boolean().optional(),
    freeItemProductId: z.string().min(1).max(60).nullable().optional(),
    freeItemQuantity: z.number().positive().max(100).optional(),
    popupEnabled: z.boolean().optional(),
    bannerEnabled: z.boolean().optional(),
    deliveredPushEnabled: z.boolean().optional(),
  }),
  reminders: z.object({
    enabled: z.boolean().optional(),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    title: z.string().trim().min(3).max(60).optional(),
    body: z.string().trim().min(3).max(160).optional(),
  }),
  // Cut-off reminders at lunch, evening snack and before dinner (Build List row 22).
  cutoffReminders: z.object({
    enabled: z.boolean().optional(),
    slots: z
      .array(
        z.object({
          key: z.enum(/** @type {[string, ...string[]]} */ (SLOT_KEYS)),
          enabled: z.boolean(),
          time: hhmm,
          title: z.string().trim().min(3).max(60),
          body: z.string().trim().min(3).max(200),
        }),
      )
      .length(SLOT_KEYS.length)
      .optional(),
    maxPerDay: z.number().int().min(1).max(10).optional(),
    quietFrom: hhmm.optional(),
    quietTo: hhmm.optional(),
    ignoredDays: z.number().int().min(0).max(30).optional(),
    lastOnlySlot: z.enum(/** @type {[string, ...string[]]} */ (SLOT_KEYS)).optional(),
    includeOffer: z.boolean().optional(),
    whatsappEnabled: z.boolean().optional(),
    whatsappTime: hhmm.optional(),
    whatsappMaxPerWeek: z.number().int().min(0).max(7).optional(),
    graceMinutes: z.number().int().min(5).max(180).optional(),
    // WP-9 reminder test A/B. The start time is set by the server when the test is switched on.
    abTestEnabled: z.boolean().optional(),
    abWinner: z.enum(['A', 'B']).nullable().optional(),
    designBLastCall: z.boolean().optional(),
  }),
  // WP-9 win-back.
  itemScorecard: z.object({
    targetMarginPct: z.number().min(0).max(90).optional(),
    repeatSharePct: z.number().min(0).max(100).optional(),
    trialWeeks: z.number().int().min(1).max(12).optional(),
  }),
  winBack: z.object({
    enabled: z.boolean().optional(),
    time: hhmm.optional(),
    day7Push: z.boolean().optional(),
    day7Title: z.string().trim().min(3).max(60).optional(),
    day7Body: z.string().trim().min(3).max(200).optional(),
    day14WhatsApp: z.boolean().optional(),
  }),
  // "Your days" — tomorrow's basket (Build List row 9).
  tomorrowBasket: z.object({
    enabled: z.boolean().optional(),
    homeCard: z.boolean().optional(),
    pushEnabled: z.boolean().optional(),
    pushForChosenDays: z.boolean().optional(),
    pushTime: hhmm.optional(),
  }),
  report: z.object({
    capacityKgPerMorning: z.number().min(1).max(100000).optional(),
    capacityFlagPct: z.number().int().min(50).max(100).optional(),
    ordersAlertPerMorning: z.number().int().min(0).max(10000).optional(),
    unitKg: z
      .object({
        BUNCH: z.number().min(0).max(20).optional(),
        PIECE: z.number().min(0).max(20).optional(),
        DOZEN: z.number().min(0).max(20).optional(),
        PACK: z.number().min(0).max(20).optional(),
      })
      .optional(),
  }),
  sourceQuestion: z.object({
    required: z.boolean().optional(),
    options: z
      .array(
        z.object({
          key: z
            .string()
            .regex(/^[A-Z][A-Z0-9_]{1,19}$/, 'Answer keys are 2–20 capital letters, digits or _.'),
          label: z.string().trim().min(2).max(60),
          enabled: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(12)
      .optional(),
  }),
  // Rapture7 Build List row 25: "Where do you buy vegetables today?" — on/off and its answers.
  currentSource: z.object({
    enabled: z.boolean().optional(),
    options: z
      .array(
        z.object({
          key: z
            .string()
            .regex(/^[A-Z][A-Z0-9_]{1,19}$/, 'Answer keys are 2–20 capital letters, digits or _.'),
          label: z.string().trim().min(2).max(60),
          enabled: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(12)
      .optional(),
  }),
  tracking: z.object({
    enabled: z.boolean().optional(),
    disabledEvents: z
      .array(z.enum(/** @type {[string, ...string[]]} */ (Object.keys(EVENT_NAMES))))
      .optional(),
  }),
  appNudges: z.object({
    countdown: z.boolean().optional(),
    countdownHours: z.number().int().min(1).max(24).optional(),
    repeatBasket: z.boolean().optional(),
  }),
  // Build list row 30: weekly quantity per adult, per product (the whole list is sent each time).
  quantityGuidance: z.object({
    enabled: z.boolean().optional(),
    weekly: z
      .record(z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), z.number().min(0).max(50))
      .refine((m) => Object.keys(m).length <= 1000, 'Too many products.')
      .optional(),
  }),
  // Rapture7 row 8: a child's share of an adult portion in a family meal plan.
  planner: z.object({
    childPortion: z
      .number()
      .min(CHILD_PORTION_MIN, 'A child’s portion is between 0.3 and 1 of an adult’s.')
      .max(CHILD_PORTION_MAX, 'A child’s portion is between 0.3 and 1 of an adult’s.')
      .optional(),
    openToCustomers: z.boolean().optional(),
  }),
  // Community leaderboard (WP-17): threshold, switches and the gift for each place.
  leaderboard: z.object({
    enabled: z.boolean().optional(),
    unlockAt: z.number().int().min(1).max(10000).optional(),
    unlockBasis: z.enum(['REGISTERED', 'ORDERING']).optional(),
    topN: z.number().int().min(3).max(50).optional(),
    hiddenRows: z.enum(['ANONYMOUS', 'OMIT']).optional(),
    towerBoard: z.boolean().optional(),
    compareBoard: z.boolean().optional(),
    rewardEveryone: z.boolean().optional(),
    giftFirst: z.string().trim().max(60).optional(),
    giftSecond: z.string().trim().max(60).optional(),
    giftThird: z.string().trim().max(60).optional(),
  }),
  // WP-3: the complaint window (hours from delivery) and the photo rule.
  complaints: z.object({
    windowHours: z.number().min(1).max(168).optional(),
    photoRequired: z.boolean().optional(),
  }),
  // WP-3: whether customers may choose "Leave at the door".
  handover: z.object({
    doorEnabled: z.boolean().optional(),
  }),
  // Build List row 4: reusable bags on/off, and how many bags the stepper starts at.
  bags: z.object({
    enabled: z.boolean().optional(),
    defaultPerOrder: z.number().int().min(0).max(BAG_MAX).optional(),
  }),
  // Build List row 5: the reasons asked for whenever money (or a replacement) goes back.
  refundReasons: z.object({
    options: z
      .array(
        z.object({
          key: z.string().regex(REASON_KEY, 'Reason keys are 2–24 capital letters, digits or _.'),
          label: z.string().trim().min(2).max(60),
          enabled: z.boolean().optional(),
          noteRequired: z.boolean().optional(),
        }),
      )
      .min(1)
      .max(20)
      .optional(),
  }),
};

/**
 * "Where do you buy vegetables today?" — every answer so far: counts, and the newest answers with
 * what customers typed after "Somewhere else". Community and date only; no name or number.
 */
adminBusinessRouter.get(
  '/business/current-source/answers',
  asyncHandler(async (_req, res) => {
    res.json(currentSourceAnswers((id) => getCommunity(id)?.name || null));
  }),
);

adminBusinessRouter.get(
  '/business/settings/:name',
  asyncHandler(async (req, res) => {
    if (!SETTINGS_SCHEMAS[req.params.name]) throw fail(404, 'NOT_FOUND', 'No such settings.');
    res.json({ settings: getSettings(req.params.name) });
  }),
);

adminBusinessRouter.put(
  '/business/settings/:name',
  asyncHandler(async (req, res) => {
    const schema = SETTINGS_SCHEMAS[req.params.name];
    if (!schema) throw fail(404, 'NOT_FOUND', 'No such settings.');
    const r = schema.safeParse(req.body || {});
    if (!r.success)
      // The issues go with it (as validateBody sends them), so the console can say which
      // setting was refused. The message alone named no field.
      throw fail(
        422,
        'VALIDATION',
        r.error.issues[0]?.message || 'Check the values.',
        r.error.issues,
      );
    const current = getSettings(req.params.name);
    const next = { ...current, ...r.data };
    if (req.params.name === 'launchOffer' && next.endDate < next.startDate)
      throw fail(422, 'VALIDATION', 'The offer ends before it starts.');
    if (req.params.name === 'launchOffer' && r.data.communityStartDates)
      for (const id of Object.keys(r.data.communityStartDates))
        if (!getCommunity(id))
          throw fail(422, 'VALIDATION', 'One of those communities does not exist.');
    if (req.params.name === 'launchOffer' && next.freeItemEnabled) {
      const p = next.freeItemProductId ? getProduct(next.freeItemProductId) : null;
      if (!p)
        throw fail(422, 'VALIDATION', 'Choose the product to give free with the first order.');
    }
    // WP-11: the admin has now seen the list with the ad answer in it; what they save stands.
    if (req.params.name === 'sourceQuestion' && r.data.options)
      /** @type {any} */ (r.data).socialAdOffered = true;
    if (
      req.params.name === 'cutoffReminders' &&
      r.data.abTestEnabled === true &&
      !current.abTestEnabled
    )
      /** @type {any} */ (r.data).abTestStartedAt = new Date().toISOString();
    if (req.params.name === 'cutoffReminders' && r.data.slots) {
      const keys = r.data.slots.map((x) => x.key);
      if (new Set(keys).size !== keys.length)
        throw fail(422, 'VALIDATION', 'Each reminder time can appear once.');
    }
    if (
      (req.params.name === 'sourceQuestion' || req.params.name === 'currentSource') &&
      r.data.options
    ) {
      const keys = r.data.options.map((o) => o.key);
      if (new Set(keys).size !== keys.length)
        throw fail(422, 'VALIDATION', 'Two answers share a key.');
      if (!r.data.options.some((o) => o.enabled !== false))
        throw fail(422, 'VALIDATION', 'Keep at least one answer switched on.');
    }
    if (req.params.name === 'refundReasons' && r.data.options) {
      const keys = r.data.options.map((o) => o.key);
      if (new Set(keys).size !== keys.length)
        throw fail(422, 'VALIDATION', 'Two reasons share a key.');
      if (!r.data.options.some((o) => o.enabled !== false))
        throw fail(422, 'VALIDATION', 'Keep at least one reason switched on.');
      // A key the reports already group by stays: switch it off instead of deleting it.
      const gone = [...usedReasonKeys()].filter((k) => !keys.includes(k));
      if (gone.length)
        throw fail(
          422,
          'REASON_IN_USE',
          `“${reasonLabel(gone[0])}” has been used on a refund, so it cannot be removed. Switch it off instead.`,
          { keys: gone },
        );
    }
    // Checked, valid, and exactly what is already saved: not a change of settings.
    if (changesNothing(current, r.data)) return res.json({ settings: current, unchanged: true });
    const settings = await saveSettings(req.params.name, r.data);
    await recordAction({
      staff: req.staff,
      action: 'SETTINGS_CHANGED',
      target: req.params.name,
      details: r.data,
    });
    res.json({ settings });
  }),
);

// The Friday report (brief §05) and the weekly export (orders, customers, events — pseudonymous).
adminBusinessRouter.get(
  '/report/weekly',
  asyncHandler(async (req, res) => res.json(weeklyReport(weekOf(req.query)))),
);

adminBusinessRouter.get(
  '/report/weekly.xlsx',
  asyncHandler(async (req, res) => {
    const week = weekOf(req.query);
    const r = weeklyReport(week);
    const rows = weeklyExportRows(week);
    // Times and days go in as real Excel dates in India time, with the day written out
    // (tracker 10 Dec 2026, #4). The header names stay exactly as they were: the agency's own
    // sheets read them.
    const DATED = {
      placed_at: 'datetime',
      delivered_at: 'datetime',
      at: 'datetime',
      delivery_date: 'date',
      first_order_date: 'date',
      last_order_date: 'date',
    };
    const col = (keys) =>
      keys.map((k) => ({
        header: k,
        key: k,
        date: DATED[k],
        width: DATED[k] === 'datetime' ? 24 : DATED[k] ? 18 : Math.max(12, k.length + 2),
      }));
    // The sheet said nothing about WHICH week it was: the dates were only in the file name, which
    // is the first thing lost when the file is renamed or forwarded (tracker 4 Dec 2026, #9).
    const longDay = (iso) =>
      new Date(`${iso}T00:00:00Z`)
        .toLocaleDateString('en-IN', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        })
        .replace(/,/g, ''); // "Mon 2 Nov 2026"
    const metric = [
      { metric: 'Week', value: `${longDay(week.from)} to ${longDay(week.to)}`, cut: '' },
      {
        metric: 'Report downloaded on',
        value: new Date().toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }),
        cut: 'India time',
      },
      // Said in the sheet itself. It was passed to the workbook as a "subtitle", which the
      // builder does not write anywhere, so the file never carried it (sweep 8 Dec 2026).
      {
        metric: 'Privacy',
        value: 'Households are one-way keys — no names, numbers or flats.',
        cut: '',
      },
      {
        metric: 'Weekly ordering households',
        value: r.northStar.households,
        cut: 'see Orders sheet by community/tower',
      },
      { metric: 'Counter sessions', value: r.assisted.sessions, cut: '' },
      {
        metric: 'Assisted first orders per counter session',
        value: r.assisted.perSession,
        cut: '',
      },
      {
        metric: 'Second order within 7 days (%)',
        value: r.secondOrder.within7Pct,
        cut: `${r.secondOrder.hit7}/${r.secondOrder.eligible7}`,
      },
      {
        metric: 'Second order within 30 days (%)',
        value: r.secondOrder.within30Pct,
        cut: `${r.secondOrder.hit30}/${r.secondOrder.eligible30}`,
      },
      { metric: 'Ordering three weeks running', value: r.threeWeeks.households, cut: '' },
      {
        metric: 'Average basket (₹), all',
        value: r.basketValue.allPaise == null ? null : r.basketValue.allPaise / 100,
        cut: '',
      },
      {
        metric: 'Average basket (₹), 1st orders',
        value: r.basketValue.firstPaise == null ? null : r.basketValue.firstPaise / 100,
        cut: '',
      },
      {
        metric: 'Average basket (₹), 2nd orders',
        value: r.basketValue.secondPaise == null ? null : r.basketValue.secondPaise / 100,
        cut: '',
      },
      {
        metric: 'Average basket (₹), later orders',
        value: r.basketValue.laterPaise == null ? null : r.basketValue.laterPaise / 100,
        cut: '',
      },
      {
        metric: 'Discount cost (₹)',
        value: r.discounts.totalPaise / 100,
        cut: r.discounts.byType.map((d) => `${d.type} ₹${d.paise / 100}`).join(', '),
      },
      {
        metric: 'Margin left after discount, packaging and delivery (%)',
        value: r.discounts.marginLeftPct,
        cut: '',
      },
      {
        metric: 'On-time delivery (%)',
        value: r.onTime.onTimePct,
        cut: `${r.onTime.onTime}/${r.onTime.delivered}`,
      },
      {
        metric: 'Refund rate (%)',
        value: r.refunds.ratePct,
        cut: r.refunds.byReason.map((x) => `${x.key} ${x.n}`).join(', '),
      },
      {
        metric: 'Referral share of first orders (%)',
        value: r.referral.sharePct,
        cut: `${r.referral.withReferrer}/${r.referral.firstOrders}`,
      },
      {
        metric: 'Sign-ups without an order (D8)',
        value: r.signupsNoOrder.total,
        cut: `${r.signupsNoOrder.signedUpInRange} signed up this week · ${r.signupsNoOrder.byCommunity
          .slice(0, 4)
          .map((x) => `${x.key} ${x.n}`)
          .join(', ')}`,
      },
      {
        metric: 'Waitlist votes',
        value: r.waitlist.votes,
        cut: r.waitlist.byArea.map((x) => `${x.key} ${x.n}`).join(', '),
      },
    ];
    const buf = await buildWorkbook(
      [
        {
          name: 'Metrics',
          // Wide enough to read: at the default width every metric name was cut off after about
          // eleven letters ("Weekly orde…").
          columns: [
            { header: 'metric', key: 'metric', width: 56 },
            { header: 'value', key: 'value', width: 34 },
            { header: 'cut', key: 'cut', width: 44 },
          ],
          rows: metric,
        },
        {
          name: 'Orders',
          columns: col(Object.keys(rows.orders[0] || { order_number: '' })),
          rows: rows.orders,
          filter: true,
        },
        // Build List row 5: what went back and why, by the reason the operator picked.
        {
          name: 'Refunds by reason',
          columns: [
            { header: 'reason', key: 'label', width: 30 },
            { header: 'times', key: 'count', width: 10 },
            { header: 'refunds', key: 'refunds', width: 10 },
            { header: 'replacements', key: 'replacements', width: 14 },
            { header: 'orders', key: 'orders', width: 10 },
            { header: 'amount (₹)', key: 'amount', width: 14 },
          ],
          rows: r.refunds.reasons.byReason.map((x) => ({ ...x, amount: x.amountPaise / 100 })),
        },
        // Rapture7 WP-14: the item scorecard for the week, from week 1.
        {
          name: 'Item scorecard',
          columns: [
            { header: 'item', key: 'name', width: 26 },
            { header: 'group', key: 'groupLabel', width: 22 },
            { header: 'orders/week', key: 'ordersPerWeek', width: 12 },
            { header: 'households', key: 'households', width: 12 },
            { header: 'repeat buyers', key: 'repeatBuyers', width: 14 },
            { header: 'margin per unit (₹)', key: 'marginPerUnit', width: 18 },
            { header: 'margin after wastage %', key: 'marginAfterWastagePct', width: 22 },
            { header: 'wastage (₹)', key: 'wastage', width: 12 },
            { header: 'trial', key: 'trialState', width: 14 },
          ],
          rows: itemScorecard(week).items.map((x) => ({
            ...x,
            groupLabel: GROUPS[x.group],
            marginPerUnit: x.marginPerUnitPaise == null ? '' : Number(x.marginPerUnitPaise) / 100,
            wastage: Number(x.wastagePaise) / 100,
            trialState: x.trial ? x.trial.decision || x.trial.state : '',
          })),
          filter: true,
        },
        {
          name: 'Customers',
          columns: col(Object.keys(rows.customers[0] || { household: '' })),
          rows: rows.customers,
          filter: true,
        },
        {
          name: 'Events',
          columns: col(['event', 'at', 'household', 'properties']),
          rows: rows.events,
          filter: true,
        },
        // What each column means, in the file itself (tracker 10 Dec 2026, #3: "what does the
        // household column mean?").
        {
          name: 'Guide',
          columns: [
            { header: 'column', key: 'column', width: 22 },
            { header: 'what it means', key: 'meaning', width: 110 },
          ],
          rows: WEEKLY_GUIDE,
          filter: false,
        },
      ],
      {
        title: `Fooducia weekly report ${week.from} to ${week.to}`,
        subtitle: 'Households are one-way keys — no names, numbers or flats.',
      },
    );
    await recordAction({ staff: req.staff, action: 'WEEKLY_REPORT_EXPORTED', target: week.from });
    sendWorkbook(res, buf, `fooducia-weekly-${week.from}.xlsx`);
  }),
);

adminBusinessRouter.get(
  '/events',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    const fromMs = Date.parse(`${range.from}T00:00:00+05:30`);
    const toMs = Date.parse(`${range.to}T23:59:59+05:30`);
    const name = req.query.name ? String(req.query.name) : null;
    const list = listEvents({ fromMs, toMs, name }).slice(0, 500);
    const counts = {};
    for (const e of listEvents({ fromMs, toMs })) counts[e.name] = (counts[e.name] || 0) + 1;
    res.json({
      range,
      counts,
      names: Object.keys(EVENT_NAMES),
      events: list.map((e) => ({ ...e, customerId: undefined })),
    });
  }),
);

// ── tagged links (/go) ───────────────────────────────────────────────────────
// A saved link per counter, WhatsApp post or flyer. The link is just its tag; scans and installs are
// counted by tag, so editing a saved link changes what it points at from then on — older scans stay
// with the tag they came in on.
const tagPart = (max = 40) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[A-Za-z0-9_-]*$/, 'Letters, digits, - and _ only.')
    .optional()
    .nullable();
const TagLinkBody = z.object({
  name: z.string().trim().min(2).max(80),
  src: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/, 'Letters, digits, - and _ only.'),
  p: tagPart(),
  c: tagPart(),
  r: tagPart(),
  note: z.string().trim().max(200).optional().nullable(),
  active: z.boolean().optional(),
});
const tagOf = (l) => ({
  src: String(l.src || '').toLowerCase(),
  p: l.p ? String(l.p).toUpperCase() : '',
  c: l.c ? String(l.c).toLowerCase() : '',
  r: l.r ? String(l.r).toUpperCase() : '',
});
function goUrlOf(l) {
  const t = tagOf(l);
  const q = new URLSearchParams();
  for (const k of ['src', 'p', 'c', 'r']) if (t[k]) q.set(k, t[k]);
  return `https://fooducia.health/go?${q.toString()}`;
}
function linkView(l) {
  const t = tagOf(l);
  const scans = listOps('linkClick')
    .filter((k) => k.src === t.src && (k.p || '') === t.p && (k.c || '') === t.c)
    .reduce((n, k) => n + (k.n || 0), 0);
  const installs = listOps('installSource').filter(
    (i) => (i.src || '') === t.src && (i.p || '') === t.p && (i.c || '') === t.c,
  ).length;
  return { ...l, url: goUrlOf(l), scans, installs };
}

adminBusinessRouter.get(
  '/growth/links',
  asyncHandler(async (_req, res) =>
    res.json({
      links: listOps('tagLink')
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
        .map(linkView),
    }),
  ),
);

adminBusinessRouter.post(
  '/growth/links',
  validateBody(TagLinkBody),
  asyncHandler(async (req, res) => {
    if (req.body.p && !getOps('promoter', normaliseCode(req.body.p)))
      throw fail(422, 'VALIDATION', `No promoter with the code ${normaliseCode(req.body.p)}.`);
    const saved = await putOps('tagLink', newId('tl', 8), {
      ...req.body,
      active: req.body.active !== false,
      createdAt: new Date().toISOString(),
    });
    await recordAction({ staff: req.staff, action: 'TAG_LINK_CREATED', target: saved.id });
    res.status(201).json({ link: linkView(saved) });
  }),
);

adminBusinessRouter.patch(
  '/growth/links/:id',
  validateBody(TagLinkBody.partial()),
  asyncHandler(async (req, res) => {
    const cur = getOps('tagLink', req.params.id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No such link.');
    if (req.body.p && !getOps('promoter', normaliseCode(req.body.p)))
      throw fail(422, 'VALIDATION', `No promoter with the code ${normaliseCode(req.body.p)}.`);
    if (changesNothing(cur, req.body)) return res.json({ link: linkView(cur), unchanged: true });
    const saved = await putOps('tagLink', cur.id, {
      ...cur,
      ...req.body,
      updatedAt: new Date().toISOString(),
    });
    await recordAction({ staff: req.staff, action: 'TAG_LINK_UPDATED', target: cur.id });
    res.json({ link: linkView(saved) });
  }),
);

adminBusinessRouter.delete(
  '/growth/links/:id',
  asyncHandler(async (req, res) => {
    if (!getOps('tagLink', req.params.id)) throw fail(404, 'NOT_FOUND', 'No such link.');
    await removeOps('tagLink', req.params.id);
    await recordAction({ staff: req.staff, action: 'TAG_LINK_DELETED', target: req.params.id });
    res.json({ ok: true });
  }),
);

// Scan counts per day and tag (anonymous). Deleting one is for clearing test scans.
adminBusinessRouter.get(
  '/growth/link-scans',
  asyncHandler(async (req, res) => {
    const range = rangeOf(req.query);
    const rows = listOps('linkClick')
      .filter((k) => k.day >= range.from && k.day <= range.to)
      .sort((a, b) => (a.day === b.day ? b.n - a.n : a.day < b.day ? 1 : -1));
    res.json({ range, scans: rows, total: rows.reduce((n, k) => n + (k.n || 0), 0) });
  }),
);

adminBusinessRouter.delete(
  '/growth/link-scans/:id',
  asyncHandler(async (req, res) => {
    if (!getOps('linkClick', req.params.id)) throw fail(404, 'NOT_FOUND', 'No such scan count.');
    await removeOps('linkClick', req.params.id);
    await recordAction({ staff: req.staff, action: 'LINK_SCANS_DELETED', target: req.params.id });
    res.json({ ok: true });
  }),
);

// Which households arrived through an install link. Masked number only, like the Customers page.
adminBusinessRouter.get(
  '/growth/install-sources',
  asyncHandler(async (_req, res) => {
    const rows = listOps('installSource')
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .map((i) => {
        const c = getCustomer(i.id);
        return {
          id: i.id,
          at: i.at,
          src: i.src || null,
          p: i.p || null,
          c: i.c || null,
          r: i.r || null,
          customer: c ? { name: c.name || null, mobileMasked: maskMobile(c.mobile) } : null,
        };
      });
    res.json({ installs: rows });
  }),
);

adminBusinessRouter.patch(
  '/growth/install-sources/:id',
  validateBody(z.object({ src: tagPart(), p: tagPart(), c: tagPart(), r: tagPart() })),
  asyncHandler(async (req, res) => {
    const cur = getOps('installSource', req.params.id);
    if (!cur) throw fail(404, 'NOT_FOUND', 'No install source for that customer.');
    const t = tagOf({ ...cur, ...req.body });
    const tag = { src: t.src || null, p: t.p || null, c: t.c || null, r: t.r || null };
    // The tag it already has: not a correction, so no `correctedAt` and nothing in the trail
    // (the twin of the order-source save, tracker 4 Dec 2026 #5).
    if (changesNothing(cur, tag)) return res.json({ install: cur, unchanged: true });
    const saved = await putOps('installSource', cur.id, {
      ...cur,
      ...tag,
      correctedAt: new Date().toISOString(),
    });
    await recordAction({
      staff: req.staff,
      action: 'INSTALL_SOURCE_CORRECTED',
      target: cur.id,
      details: req.body,
    });
    res.json({ install: saved });
  }),
);

adminBusinessRouter.delete(
  '/growth/install-sources/:id',
  asyncHandler(async (req, res) => {
    if (!getOps('installSource', req.params.id))
      throw fail(404, 'NOT_FOUND', 'No install source for that customer.');
    await removeOps('installSource', req.params.id);
    await recordAction({
      staff: req.staff,
      action: 'INSTALL_SOURCE_DELETED',
      target: req.params.id,
    });
    res.json({ ok: true });
  }),
);

// One event can be removed — for test traffic. Audit-logged.
adminBusinessRouter.delete(
  '/events/:id',
  asyncHandler(async (req, res) => {
    if (!getOps('event', req.params.id)) throw fail(404, 'NOT_FOUND', 'No such event.');
    await removeOps('event', req.params.id);
    await recordAction({ staff: req.staff, action: 'EVENT_DELETED', target: req.params.id });
    res.json({ ok: true });
  }),
);

// Cut-off reminders: who a reminder would reach now, and sending one slot straight away.
adminBusinessRouter.get(
  '/business/reminders/preview',
  asyncHandler(async (_req, res) => {
    const s = reminderSettings();
    res.json({ ...reminderAudience(), slots: s.slots });
  }),
);

adminBusinessRouter.post(
  '/business/reminders/send-now',
  validateBody(
    z.object({ slot: z.enum(/** @type {[string, ...string[]]} */ (SLOT_KEYS)).default('tea') }),
  ),
  asyncHandler(async (req, res) => {
    const slot = req.body.slot;
    if (getOps('reminder', `auto-${todayISO()}-${slot}`))
      throw fail(409, 'ALREADY_SENT', 'That reminder has already gone out today.');
    const sent = await runReminderSlot(slot, Date.now(), { force: true });
    await recordAction({ staff: req.staff, action: 'REMINDER_SENT_NOW', details: { slot, sent } });
    res.json({ sent, slot });
  }),
);
