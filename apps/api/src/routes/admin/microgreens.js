/**
 * Microgreens admin setup (M2, M3) — on the /admin sub-router, so adminAuth + adminAuthorize have
 * already run and the caller is a full admin (the RULES entry for `/microgreens` is ADMIN_UP).
 *   GET /microgreens/catalog       the packs (active or not), the settings, the community list
 *   PUT /microgreens/plans/:id     edit a pack: per-size prices, on/off, which communities (R21)
 *   PUT /microgreens/settings      edit the module settings: lead/cadence/notice, limits, caps
 *
 * Writes are audited. Nothing here moves money or touches a household — it is configuration — so an
 * ordinary admin may do it; the money-moving Google gate does not apply.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import { recordAction } from '../../lib/audit.js';
import { csvEscape } from '../../lib/csv.js';
import { PACK_BY_ID, GREEN_BY_KEY } from '../../data/microgreens-packs.js';
import {
  adminCatalog,
  updatePack,
  updateGreen,
  updateSettings,
} from '../../microgreens-admin-store.js';
import {
  listAll,
  adminListBoxes,
  adminAdvanceBox,
  adminMoveBox,
  adminSkipBox,
  adminRefundBox,
  adminReplaceBox,
  adminDashboard,
  growerSowingList,
  growerHarvestList,
  labelData,
  capacityState,
  listWaitlist,
} from '../../subscription-store.js';
import { getCustomer, ledgerPush } from '../../customer-store.js';
import { addDays } from '../../lib/subscription-math.js';
import {
  generateDueBoxOrders,
  runRenewals,
  remindTomorrowBoxes,
} from '../../lib/subscription-cycle.js';

export const adminMicrogreensRouter = Router();

adminMicrogreensRouter.get(
  '/microgreens/catalog',
  asyncHandler(async (_req, res) => {
    res.json(adminCatalog());
  }),
);

/**
 * GET /microgreens/subscriptions — every household subscription, newest first, for ops to fulfil by
 * hand until the automated box→order pipeline exists. Read-only; carries the customer's name and
 * mobile so a box can actually be delivered (ADMIN_UP only, like the rest of this router). Also
 * returns the R20 capacity state (active/new-today against the owner's caps) and the standing
 * waitlist — the households to call the moment a slot opens — enriched with name + mobile.
 */
adminMicrogreensRouter.get(
  '/microgreens/subscriptions',
  asyncHandler(async (_req, res) => {
    const capacity = capacityState();
    const waitlist = listWaitlist().map((w) => {
      const c = getCustomer(w.customerId);
      const pack = w.planId ? PACK_BY_ID[w.planId] : null;
      return {
        customerId: w.customerId,
        customerName: c?.name || null,
        customerMobile: c?.mobile || null,
        planId: w.planId || null,
        planName: pack?.name || null,
        sizeKey: w.sizeKey || null,
        communityId: w.communityId || null,
        at: w.at,
      };
    });
    const subscriptions = listAll().map((s) => {
      const c = getCustomer(s.customerId);
      const scheduled = s.boxes.filter((b) => b.stage === 'Scheduled');
      return {
        id: s.id,
        customerId: s.customerId,
        customerName: c?.name || null,
        customerMobile: c?.mobile || null,
        planName: s.planName,
        sizeKey: s.sizeKey,
        status: s.status,
        pricePaise: s.pricePaise,
        paidPaise: s.paidPaise ?? null,
        communityId: s.communityId || null,
        nextDeliveryDate: scheduled.map((b) => b.deliveryDate).sort()[0] || null,
        boxesLeft: scheduled.length,
        boxesTotal: s.boxesTotal,
        startDate: s.startDate,
        createdAt: s.createdAt,
      };
    });
    res.json({ subscriptions, capacity, waitlist });
  }),
);

// ───────────────────────────── Box tracking (M12, M19) and the dashboard (M21) ─────────────────
// Staff watch every box by date, walk it along the tracker, move/skip/replace it, or refund one to
// the wallet (reason stored, event recorded). Still ADMIN_UP — these touch a household and, for a
// refund, move money, so the delivery/purchasing roles are kept out by the RULES entry, not here.

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const reasonField = z.string().trim().max(200).optional();
const asReason = (req) => (req.body?.reason ? String(req.body.reason).slice(0, 200) : null);

/** Attach the household's name + mobile to a box row (ops need them to actually deliver). */
function withCustomer(row) {
  const c = getCustomer(row.customerId);
  return { ...row, customerName: c?.name || null, customerMobile: c?.mobile || null };
}

/**
 * GET /microgreens/boxes?from=&to= — every box across all subscriptions in the window (default the
 * next 14 days plus the last 3), earliest first, for the grower-and-delivery view the spec's "Boxes"
 * tracking area asks for (boxes due per day, sown/delivered/skipped/moved).
 */
adminMicrogreensRouter.get(
  '/microgreens/boxes',
  asyncHandler(async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const from = ISO.test(String(req.query.from)) ? String(req.query.from) : addDays(today, -3);
    const to = ISO.test(String(req.query.to)) ? String(req.query.to) : addDays(today, 14);
    const boxes = adminListBoxes({ from, to }).map(withCustomer);
    res.json({ from, to, boxes });
  }),
);

/** GET /microgreens/dashboard — the ops figures (M21), grouped for any date range in memory. */
adminMicrogreensRouter.get(
  '/microgreens/dashboard',
  asyncHandler(async (_req, res) => {
    res.json(adminDashboard());
  }),
);

/** GET /microgreens/boxes.csv — the box list as a sheet (the spec wants every tracking area exportable). */
adminMicrogreensRouter.get(
  '/microgreens/boxes.csv',
  asyncHandler(async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const from = ISO.test(String(req.query.from)) ? String(req.query.from) : addDays(today, -31);
    const to = ISO.test(String(req.query.to)) ? String(req.query.to) : addDays(today, 31);
    const rows = adminListBoxes({ from, to });
    // Shared, formula-injection-safe escaper (neutralises leading = + - @ so a cell can't execute
    // when ops opens the file in Excel/Sheets) — same one the orders/procurement exports use.
    const esc = csvEscape;
    const header = [
      'deliveryDate',
      'boxNumber',
      'stage',
      'planName',
      'sizeKey',
      'communityId',
      'subStatus',
      'subscriptionId',
    ];
    const csv = [header.join(',')]
      .concat(rows.map((r) => header.map((h) => esc(r[h])).join(',')))
      .join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="microgreens-boxes-${from}_${to}.csv"`,
    );
    res.send(csv);
  }),
);

/**
 * POST /microgreens/cycle/run — run the whole microgreens cycle by hand, the same work the hourly
 * timer does: generate a prepaid delivery order for every due box (M13), send renewal reminders and
 * lapse overdue subscriptions (M9/R12), and send the evening-before prompts (M10). All idempotent —
 * a box with an order is skipped, each reminder goes out once — so it is safe to press repeatedly.
 * Lets ops kick the morning run early, or recover if the timer was down. Returns the three summaries.
 */
adminMicrogreensRouter.post(
  '/microgreens/cycle/run',
  asyncHandler(async (req, res) => {
    const orders = await generateDueBoxOrders({});
    // A manual run is a deliberate "kick the morning run early / recover a missed tick", so it is
    // not held for the send window — quiet hours (R26) and the daily cap still bind it.
    const renewals = runRenewals({ enforceWindow: false });
    const reminders = remindTomorrowBoxes({ enforceWindow: false });
    const summary = { ...orders, renewals, reminders };
    await recordAction({
      staff: req.staff,
      action: 'MG_BOX_CYCLE',
      target: null,
      details: summary,
    });
    res.json({ ok: true, ...summary });
  }),
);

const dayParam = (req) => (ISO.test(String(req.query.day)) ? String(req.query.day) : undefined);

/**
 * The grower / ops lists (M16–M18). Served behind the admin for now (grower-app login is blocked on
 * the grower's phone number); no household PII — only pack, size, grams, order code and community.
 *   GET /microgreens/grower/sowing?day=   boxes to sow that day (default today)
 *   GET /microgreens/grower/harvest?day=  boxes to harvest & pack for that delivery day (default tomorrow)
 *   GET /microgreens/grower/labels?day=   label data for that delivery day (default tomorrow)
 */
adminMicrogreensRouter.get(
  '/microgreens/grower/sowing',
  asyncHandler(async (req, res) => {
    const rows = growerSowingList(dayParam(req));
    res.json({ rows, count: rows.length });
  }),
);
adminMicrogreensRouter.get(
  '/microgreens/grower/harvest',
  asyncHandler(async (req, res) => {
    const rows = growerHarvestList(dayParam(req));
    res.json({ rows, count: rows.length });
  }),
);
adminMicrogreensRouter.get(
  '/microgreens/grower/labels',
  asyncHandler(async (req, res) => {
    const rows = labelData(dayParam(req));
    res.json({ rows, count: rows.length });
  }),
);

/** The staff box actions all share this shape: map the store's {error} to fail(), audit, return. */
async function boxAction(req, res, result, { action, extra = {} }) {
  if (result.error) throw fail(result.error.status, result.error.code, result.error.message);
  await recordAction({
    staff: req.staff,
    action,
    target: `${req.params.subId}:${req.params.boxId}`,
    details: { reason: asReason(req), ...extra },
  });
  res.json({ ok: true, box: result.box, ...extra });
}

const StageBody = z.object({
  stage: z.enum(['Sown', 'Harvested', 'OnWay', 'Delivered']),
  reason: reasonField,
});

/** POST /microgreens/boxes/:subId/:boxId/stage — walk a box forward (grower/admin marks, M12/M15). */
adminMicrogreensRouter.post(
  '/microgreens/boxes/:subId/:boxId/stage',
  validateBody(StageBody),
  asyncHandler(async (req, res) => {
    const r = adminAdvanceBox(req.params.subId, req.params.boxId, req.body.stage, {
      reason: asReason(req),
      actor: req.staff?.email || 'admin',
    });
    await boxAction(req, res, r, { action: 'MG_BOX_STAGE', extra: { stage: req.body.stage } });
  }),
);

const MoveBody = z.object({ deliveryDate: z.string().regex(ISO), reason: reasonField });

/** POST /microgreens/boxes/:subId/:boxId/move — reschedule a not-yet-delivered box (R3/R24). */
adminMicrogreensRouter.post(
  '/microgreens/boxes/:subId/:boxId/move',
  validateBody(MoveBody),
  asyncHandler(async (req, res) => {
    const r = adminMoveBox(req.params.subId, req.params.boxId, req.body.deliveryDate, {
      reason: asReason(req),
      actor: req.staff?.email || 'admin',
    });
    await boxAction(req, res, r, {
      action: 'MG_BOX_MOVE',
      extra: { deliveryDate: req.body.deliveryDate },
    });
  }),
);

/** POST /microgreens/boxes/:subId/:boxId/skip — staff skip a box (crop failure / non-delivery). */
adminMicrogreensRouter.post(
  '/microgreens/boxes/:subId/:boxId/skip',
  validateBody(z.object({ reason: reasonField })),
  asyncHandler(async (req, res) => {
    const r = adminSkipBox(req.params.subId, req.params.boxId, {
      reason: asReason(req),
      actor: req.staff?.email || 'admin',
    });
    await boxAction(req, res, r, { action: 'MG_BOX_SKIP' });
  }),
);

/** POST /microgreens/boxes/:subId/:boxId/replace — add a replacement box at the end (M13/R25). */
adminMicrogreensRouter.post(
  '/microgreens/boxes/:subId/:boxId/replace',
  validateBody(z.object({ reason: reasonField })),
  asyncHandler(async (req, res) => {
    const r = adminReplaceBox(req.params.subId, req.params.boxId, {
      reason: asReason(req),
      actor: req.staff?.email || 'admin',
    });
    await boxAction(req, res, r, { action: 'MG_BOX_REPLACE' });
  }),
);

/**
 * POST /microgreens/boxes/:subId/:boxId/refund — refund one box to the household's wallet (M19/R25).
 * The store marks the box and returns the paise; the credit is pushed here, idempotent per box.
 */
adminMicrogreensRouter.post(
  '/microgreens/boxes/:subId/:boxId/refund',
  validateBody(z.object({ reason: reasonField })),
  asyncHandler(async (req, res) => {
    const r = adminRefundBox(req.params.subId, req.params.boxId, {
      reason: asReason(req),
      actor: req.staff?.email || 'admin',
    });
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    if (r.refundPaise > 0) {
      ledgerPush(
        r.subscription.customerId,
        'CREDIT',
        r.refundPaise,
        'REFUND',
        `subscription-box:${req.params.boxId}`,
        'Microgreens box refunded to your wallet',
        { idempotencyKey: `box-refund:${req.params.boxId}` },
      );
    }
    await recordAction({
      staff: req.staff,
      action: 'MG_BOX_REFUND',
      target: `${req.params.subId}:${req.params.boxId}`,
      details: { reason: asReason(req), refundPaise: r.refundPaise },
    });
    res.json({ ok: true, box: r.box, refundPaise: r.refundPaise });
  }),
);

const priceInt = z.number().int().min(0).max(100000000); // ≤ ₹10,00,000, in paise
// The photo URL the upload endpoint (/admin/products/upload-image) hands back; null clears it.
const imageUrl = z.string().url().max(500).nullable();
const PlanBody = z
  .object({
    prices: z.object({ single: priceInt, couple: priceInt, family: priceInt }).partial().optional(),
    isActive: z.boolean().optional(),
    communities: z.array(z.string().min(1)).nullable().optional(),
    image: imageUrl.optional(),
    // The owner's pack photos as a carousel (up to 8). An empty array clears them.
    images: z.array(z.string().url().max(500)).max(8).optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change.' });

adminMicrogreensRouter.put(
  '/microgreens/plans/:id',
  validateBody(PlanBody),
  asyncHandler(async (req, res) => {
    if (!PACK_BY_ID[req.params.id]) throw fail(404, 'NOT_FOUND', 'Pack not found.');
    const before = adminCatalog().packs.find((p) => p.id === req.params.id);
    const pack = updatePack(req.params.id, req.body);
    await recordAction({
      staff: req.staff,
      action: 'MG_PLAN_UPDATED',
      target: req.params.id,
      details: { before, after: pack },
    });
    res.json({ pack });
  }),
);

const GreenBody = z
  .object({ image: imageUrl })
  .refine((b) => b.image !== undefined, { message: 'Nothing to change.' });

adminMicrogreensRouter.put(
  '/microgreens/greens/:key',
  validateBody(GreenBody),
  asyncHandler(async (req, res) => {
    if (!GREEN_BY_KEY[req.params.key]) throw fail(404, 'NOT_FOUND', 'Green not found.');
    const before = adminCatalog().greens.find((g) => g.key === req.params.key);
    const green = updateGreen(req.params.key, req.body);
    await recordAction({
      staff: req.staff,
      action: 'MG_GREEN_UPDATED',
      target: req.params.key,
      details: { before, after: green },
    });
    res.json({ green });
  }),
);

const intField = z.number().int();
const SettingsBody = z
  .object({
    boxesTotal: intField.min(1).max(12),
    cadenceDays: intField.min(1).max(30),
    leadDays: intField.min(1).max(60),
    noticeDays: intField.min(0).max(60),
    maxSkipsPerMonth: intField.min(0).max(4),
    maxPauseWeeks: intField.min(1).max(12),
    capNewPerDay: intField.min(0).max(100000),
    capActive: intField.min(0).max(1000000),
    // R15/M11: the add-on-no-minimum switch; R3: the non-delivery day lists; M16: grow days.
    // The store (updateSettings) already clamps and sanitises each of these — the schema only
    // needs to let them through, since validateBody strips keys it doesn't declare.
    addOnNoMinimum: z.boolean(),
    growDays: intField.min(1).max(30),
    nonDeliveryWeekdays: z.array(intField.min(0).max(6)).max(7),
    nonDeliveryDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(366),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change.' });

adminMicrogreensRouter.put(
  '/microgreens/settings',
  validateBody(SettingsBody),
  asyncHandler(async (req, res) => {
    const before = adminCatalog().settings;
    const settings = updateSettings(req.body);
    await recordAction({
      staff: req.staff,
      action: 'MG_SETTINGS_UPDATED',
      target: null,
      details: { before, after: settings },
    });
    res.json({ settings });
  }),
);
