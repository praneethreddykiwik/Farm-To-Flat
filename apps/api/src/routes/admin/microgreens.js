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
import { PACK_BY_ID, GREEN_BY_KEY } from '../../data/microgreens-packs.js';
import { adminCatalog, updatePack, updateGreen, updateSettings } from '../../microgreens-admin-store.js';
import { listAll } from '../../subscription-store.js';
import { getCustomer } from '../../customer-store.js';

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
 * mobile so a box can actually be delivered (ADMIN_UP only, like the rest of this router).
 */
adminMicrogreensRouter.get(
  '/microgreens/subscriptions',
  asyncHandler(async (_req, res) => {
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
    res.json({ subscriptions });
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
