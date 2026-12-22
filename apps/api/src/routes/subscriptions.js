/**
 * Microgreens subscriptions (customer). Mounted behind requireAuth, so req.customerId is the caller.
 *   GET    /subscriptions/plans            the four packs (M1, M2)
 *   GET    /subscriptions/plans/:id        one pack, with greens, nutrition, storage (M4)
 *   POST   /subscriptions                  enroll → a subscription + four scheduled boxes (M5, M6)
 *   GET    /subscriptions/mine             this household's subscriptions (M7)
 *   PATCH  /subscriptions/:id              skip | pause | resume | changeSize (M7, M8, R5–R7)
 *   DELETE /subscriptions/:id              cancel, refunding un-sown boxes to wallet (R8)
 *   POST   /subscriptions/:id/feedback     first-box rating (M14)
 *
 * Payment: the spec is month-upfront, no COD, and a failed payment creates nothing (M6, R11). The
 * Razorpay capture + wallet credit are phase 2 (they reuse lib/razorpay.js + capture.js + the
 * WalletLedger). In this phase enroll creates the subscription directly, under mocks, so the
 * customer flow can be built and tested end to end.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../http.js';
import { validateBody } from '../validate.js';
import { customerPacks } from '../microgreens-admin-store.js';
import {
  createSubscription, listForCustomer, getById, view,
  skipBox, pause, resume, changeSize, cancel,
} from '../subscription-store.js';

export const subscriptionsRouter = Router();

const SIZE = z.enum(['single', 'couple', 'family']);
const ISO_DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

subscriptionsRouter.get(
  '/plans',
  asyncHandler(async (_req, res) => {
    res.json({ plans: customerPacks() });
  }),
);

subscriptionsRouter.get(
  '/plans/:id',
  asyncHandler(async (req, res) => {
    // Only packs that are on sale are shown to a household (an off pack 404s, like an unknown one).
    const plan = customerPacks().find((p) => p.id === req.params.id);
    if (!plan) throw fail(404, 'NOT_FOUND', 'Pack not found.');
    res.json({ plan });
  }),
);

const EnrollBody = z.object({
  planId: z.string().min(1),
  sizeKey: SIZE,
  addressId: z.string().min(1).optional(),
  communityId: z.string().min(1).optional(),
});
subscriptionsRouter.post(
  '/',
  validateBody(EnrollBody),
  asyncHandler(async (req, res) => {
    const r = createSubscription({
      customerId: req.customerId,
      planId: req.body.planId,
      sizeKey: req.body.sizeKey,
      communityId: req.body.communityId || null,
    });
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    res.status(201).json({ subscription: view(r.subscription) });
  }),
);

subscriptionsRouter.get(
  '/mine',
  asyncHandler(async (req, res) => {
    res.json({ subscriptions: listForCustomer(req.customerId).map(view) });
  }),
);

const PatchBody = z
  .object({
    action: z.enum(['skip', 'pause', 'resume', 'changeSize']),
    boxNumber: z.number().int().positive().optional(),
    sizeKey: SIZE.optional(),
    resumeDate: ISO_DAY.optional(),
  })
  .refine((b) => b.action !== 'skip' || b.boxNumber != null, { message: 'skip needs a boxNumber' })
  .refine((b) => b.action !== 'changeSize' || b.sizeKey != null, { message: 'changeSize needs a sizeKey' });

subscriptionsRouter.patch(
  '/:id',
  validateBody(PatchBody),
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const cid = req.customerId;
    let r;
    switch (req.body.action) {
      case 'skip': r = skipBox(id, cid, req.body.boxNumber); break;
      case 'pause': r = pause(id, cid); break;
      case 'resume': r = resume(id, cid, req.body.resumeDate); break;
      case 'changeSize': r = changeSize(id, cid, req.body.sizeKey); break;
      default: throw fail(422, 'VALIDATION', 'Unknown action.');
    }
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    res.json({ subscription: view(r.subscription), ...(r.priceDiffPaise != null ? { priceDiffPaise: r.priceDiffPaise } : {}) });
  }),
);

subscriptionsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const r = cancel(req.params.id, req.customerId);
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    res.json({ subscription: view(r.subscription), refundPaise: r.refundPaise, delivering: r.delivering });
  }),
);

const FeedbackBody = z.object({
  rating: z.enum(['loved', 'not_great']),
  comment: z.string().trim().max(500).optional(),
});
subscriptionsRouter.post(
  '/:id/feedback',
  validateBody(FeedbackBody),
  asyncHandler(async (req, res) => {
    const sub = getById(req.params.id);
    if (!sub || sub.customerId !== req.customerId) throw fail(404, 'NOT_FOUND', 'Subscription not found.');
    sub.feedback = { rating: req.body.rating, comment: req.body.comment || null, at: new Date().toISOString() };
    res.json({ ok: true });
  }),
);
