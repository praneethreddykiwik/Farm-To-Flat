/**
 * The grower's own API (M15–M18, R22/R23). Mounted at /api/v1/grower behind requireAuth, so the
 * caller is a signed-in number; `requireGrower` then admits ONLY a number an admin has given the
 * GROWER role. That is the whole gate: until an admin adds a grower number on the Access page,
 * `findGrowerByMobile` returns null for everyone, every route here answers 403, and the app never
 * opens the grower surface (the role never resolves). No household PII is ever returned — pack,
 * size, grams, dates, order code and community only (R29 / acceptance #8).
 *
 *   GET  /grower/home                       morning summary, the grower's packs, new subscriptions
 *   GET  /grower/sowing?day=                what to sow that day (default today) + noon deadline (M16)
 *   GET  /grower/harvest?day=               what to harvest & pack for that delivery day (M17)
 *   GET  /grower/deliveries?from=&to=       deliveries by date, default the next 14 days (M15)
 *   GET  /grower/labels?day=                label data for that delivery day (M18)
 *   POST /grower/boxes/:subId/:boxId/stage  mark a box Sown | Harvested | HandedOver (M15)
 *   POST /grower/boxes/:subId/:boxId/problem flag a failed/late tray to the admin (M15 / R24)
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../http.js';
import { validateBody } from '../validate.js';
import { getCustomer } from '../customer-store.js';
import { findGrowerByMobile } from '../access-store.js';
import {
  growerSowingList,
  growerHarvestList,
  growerDeliveries,
  growerNewSubscriptions,
  labelData,
  adminAdvanceBox,
  growerFlagProblem,
  getById,
} from '../subscription-store.js';
import { addDays } from '../lib/subscription-math.js';
import { todayISO } from '../lib/dates.js';
import {
  packIdsFor,
  filterByPacks,
  growerPacks,
  withGreens,
  sowDeadline,
  harvestDeadline,
} from '../lib/grower-view.js';
import { notifyAdmins } from '../lib/staff-notify.js';

export const growerRouter = Router();

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dayParam = (req, fallback) => (ISO.test(String(req.query.day)) ? String(req.query.day) : fallback);

/**
 * Admit only a signed-in GROWER. requireAuth (in index.js) has set req.customerId; resolve it to a
 * number, and that number to a grower. Not a grower (or no grower configured at all) → 403. The
 * resolved grower (with its pack assignment) is stashed on req.grower for the handlers.
 */
function requireGrower(req, _res, next) {
  const cust = getCustomer(req.customerId);
  const grower = cust?.mobile ? findGrowerByMobile(cust.mobile) : null;
  if (!grower) return next(fail(403, 'NOT_A_GROWER', 'Grower access is required.'));
  req.grower = grower;
  next();
}
growerRouter.use(requireGrower);

/** The box's pack, and whether this grower is allowed to touch it (R22 pack assignment). */
function assertOwnsBox(req, subId) {
  const sub = getById(subId);
  if (!sub) throw fail(404, 'NOT_FOUND', 'Subscription not found.');
  const packSet = packIdsFor(req.grower);
  if (packSet && !packSet.has(sub.planId))
    throw fail(403, 'NOT_YOUR_PACK', 'That box belongs to another grower.');
  return sub;
}

/**
 * GET /grower/home — the morning summary (Part 3: "[n] boxes to sow today. [m] boxes to harvest
 * this evening."), the grower's packs, and the newest subscriptions (acceptance #7). All restricted
 * to this grower's packs.
 */
growerRouter.get(
  '/home',
  asyncHandler(async (req, res) => {
    const packSet = packIdsFor(req.grower);
    const today = todayISO();
    const tomorrow = addDays(today, 1);
    const sowToday = filterByPacks(growerSowingList(today), packSet);
    // "harvest this evening" = packing tonight for tomorrow's delivery run.
    const harvestTonight = filterByPacks(growerHarvestList(tomorrow), packSet);
    const newSubs = filterByPacks(growerNewSubscriptions({ limit: 20 }), packSet).map(withGreens);
    res.json({
      configured: true,
      packs: growerPacks(req.grower),
      summary: {
        sowToday: sowToday.length,
        harvestTonight: harvestTonight.length,
        newCount: newSubs.length,
      },
      newSubscriptions: newSubs,
    });
  }),
);

/** GET /grower/sowing?day= — what to sow on `day` (default today), with the noon deadline (M16/R23). */
growerRouter.get(
  '/sowing',
  asyncHandler(async (req, res) => {
    const day = dayParam(req, todayISO());
    const d = sowDeadline(day);
    const rows = filterByPacks(growerSowingList(day), packIdsFor(req.grower)).map((r) => ({
      ...withGreens(r),
      ...d,
    }));
    res.json({ day, ...d, rows, count: rows.length });
  }),
);

/**
 * GET /grower/harvest?day= — what to harvest & pack for delivery on `day` (default tomorrow), with
 * the 9 PM-the-evening-before deadline (M17/R23).
 */
growerRouter.get(
  '/harvest',
  asyncHandler(async (req, res) => {
    const day = dayParam(req, addDays(todayISO(), 1));
    const d = harvestDeadline(day);
    const rows = filterByPacks(growerHarvestList(day), packIdsFor(req.grower)).map((r) => ({
      ...withGreens(r),
      ...d,
    }));
    res.json({ day, ...d, rows, count: rows.length });
  }),
);

/** GET /grower/deliveries?from=&to= — deliveries by date, default the next 14 days (M15). */
growerRouter.get(
  '/deliveries',
  asyncHandler(async (req, res) => {
    const today = todayISO();
    const from = ISO.test(String(req.query.from)) ? String(req.query.from) : today;
    const to = ISO.test(String(req.query.to)) ? String(req.query.to) : addDays(today, 14);
    const rows = filterByPacks(growerDeliveries({ from, to }), packIdsFor(req.grower));
    res.json({ from, to, rows, count: rows.length });
  }),
);

/** GET /grower/labels?day= — label data for delivery on `day` (default tomorrow), PII-free (M18). */
growerRouter.get(
  '/labels',
  asyncHandler(async (req, res) => {
    const day = dayParam(req, addDays(todayISO(), 1));
    // labelData has no packId, so filter the harvest list by pack first, then take its codes/dates.
    const packSet = packIdsFor(req.grower);
    const all = labelData(day);
    const mine = packSet
      ? all.filter((l) =>
          filterByPacks(growerHarvestList(day), packSet).some((h) => h.orderCode === l.orderCode),
        )
      : all;
    res.json({ day, rows: mine, count: mine.length });
  }),
);

const actorOf = (req) => `grower:${req.grower.id}`;

const StageBody = z.object({
  // The grower marks a box up to "handed over"; delivery/the system confirms Delivered.
  stage: z.enum(['Sown', 'Harvested', 'HandedOver']),
  reason: z.string().trim().max(200).optional(),
});
// "Handed over" is the OnWay stage in the tracker (the box is on the delivery run).
const TO_STAGE = { Sown: 'Sown', Harvested: 'Harvested', HandedOver: 'OnWay' };

/** POST /grower/boxes/:subId/:boxId/stage — the grower marks a box forward (M15). */
growerRouter.post(
  '/boxes/:subId/:boxId/stage',
  validateBody(StageBody),
  asyncHandler(async (req, res) => {
    assertOwnsBox(req, req.params.subId);
    const r = adminAdvanceBox(req.params.subId, req.params.boxId, TO_STAGE[req.body.stage], {
      reason: req.body.reason || null,
      actor: actorOf(req),
    });
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    res.json({ ok: true, box: r.box });
  }),
);

/**
 * POST /grower/boxes/:subId/:boxId/problem — the grower flags a failed or late tray (M15 "Report a
 * problem" / R24). Records the event and raises an admin alert (the admin then moves or refunds the
 * box — R24). Does not change the box stage or move money.
 */
growerRouter.post(
  '/boxes/:subId/:boxId/problem',
  validateBody(z.object({ note: z.string().trim().max(200).optional() })),
  asyncHandler(async (req, res) => {
    const sub = assertOwnsBox(req, req.params.subId);
    const r = growerFlagProblem(req.params.subId, req.params.boxId, {
      note: req.body.note || null,
      actor: actorOf(req),
    });
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    // The admin alert wording (Part 3). English — operator-facing, like every other staff alert.
    notifyAdmins({
      title: 'Grower reported a problem',
      body: `The grower reported a problem with 1 box due ${r.box.deliveryDate}. Move or refund.`,
      data: {
        type: 'GROWER_PROBLEM',
        subscriptionId: sub.id,
        boxId: r.box.id,
        deliveryDate: r.box.deliveryDate,
      },
      key: `grower-problem:${r.box.id}`,
    });
    res.json({ ok: true, box: r.box });
  }),
);
