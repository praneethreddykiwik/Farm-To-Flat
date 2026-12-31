/**
 * Microgreens subscriptions (customer). Mounted behind requireAuth, so req.customerId is the caller.
 *   GET    /subscriptions/plans            the four packs (M1, M2)
 *   GET    /subscriptions/plans/:id        one pack, with greens, nutrition, storage (M4)
 *   POST   /subscriptions                  enroll → a Razorpay payment intent for the first month (M5, M6)
 *   GET    /subscriptions/mine             this household's subscriptions (M7)
 *   PATCH  /subscriptions/:id              skip | pause | resume | changeSize (M7, M8, R5–R7)
 *   DELETE /subscriptions/:id              cancel, refunding un-sown boxes to wallet (R8)
 *   POST   /subscriptions/:id/feedback     first-box rating (M14)
 *
 * Payment (spec: month-upfront, no COD, a failed payment creates nothing — M6, R11): enrol does NOT
 * create the subscription. It mints a payment intent (reusing lib/razorpay.js + customer-store's
 * payment intents) exactly like an order checkout; the subscription is created only when the money
 * is captured, in the one place that commits a gateway payment (lib/capture.js, purpose
 * 'SUBSCRIPTION'). An abandoned payment therefore creates nothing. Cancel credits the un-sown boxes
 * back to the wallet (R8/R13) through the same ledger as an order refund.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../http.js';
import { validateBody } from '../validate.js';
import { customerPacks, effectiveSettings } from '../microgreens-admin-store.js';
import { computeSchedule } from '../lib/subscription-math.js';
import { todayISO } from '../lib/dates.js';
import {
  listForCustomer,
  view,
  getById,
  skipBox,
  pause,
  resume,
  changeSize,
  quoteSizeChange,
  cancel,
  recordFeedback,
  renewalStatus,
  capacityState,
  joinWaitlist,
} from '../subscription-store.js';
import {
  createPayment,
  setGatewayOrderId,
  ledgerPush,
  validateCoupon,
  couponDiscount,
} from '../customer-store.js';
import { createRazorpayOrder, razorpayEnabled, razorpayKeyId } from '../lib/razorpay.js';

export const subscriptionsRouter = Router();

const SIZE = z.enum(['single', 'couple', 'family']);
const ISO_DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

subscriptionsRouter.get(
  '/plans',
  asyncHandler(async (_req, res) => {
    // `capacity.open` tells the app whether to show "Subscribe" or "Join the waitlist" (R20). Only
    // the open/closed flag is exposed to a household — the raw counts stay on the admin dashboard.
    res.json({ plans: customerPacks(), capacity: { open: !capacityState().full } });
  }),
);

subscriptionsRouter.get(
  '/plans/:id',
  asyncHandler(async (req, res) => {
    // Only packs that are on sale are shown to a household (an off pack 404s, like an unknown one).
    const plan = customerPacks().find((p) => p.id === req.params.id);
    if (!plan) throw fail(404, 'NOT_FOUND', 'Pack not found.');
    // M5: a preview of the dates this household would get if it subscribed today — the first
    // delivery and the four weekly boxes — so the Review screen can state the first delivery date
    // and the weekly day BEFORE payment. The client formats the weekday in the user's language.
    const settings = effectiveSettings();
    const boxes = computeSchedule(todayISO(), settings);
    const schedule = {
      leadDays: settings.leadDays,
      cadenceDays: settings.cadenceDays,
      boxes: settings.boxesTotal,
      firstDate: boxes[0]?.deliveryDate || null,
      dates: boxes.map((b) => b.deliveryDate),
    };
    res.json({ plan: { ...plan, schedule } });
  }),
);

const EnrollBody = z.object({
  planId: z.string().min(1),
  sizeKey: SIZE,
  addressId: z.string().min(1).optional(),
  communityId: z.string().min(1).optional(),
  couponCode: z.string().trim().min(3).max(24).optional(), // R16: a subscription-only offer code
});
subscriptionsRouter.post(
  '/',
  validateBody(EnrollBody),
  asyncHandler(async (req, res) => {
    const cid = req.customerId;
    const { planId, sizeKey } = req.body;
    const communityId = req.body.communityId || null;
    // Only an on-sale pack can be enrolled — customerPacks() is exactly the on-sale list the app
    // showed, so the amount we charge is the price the customer saw on the Review screen.
    const plan = customerPacks().find((p) => p.id === planId);
    const size = plan?.sizes.find((s) => s.key === sizeKey);
    if (!plan || !size)
      throw fail(422, 'PLAN_NOT_FOUND', 'That pack or size is no longer available.');

    // R20: at capacity, take no money — record the household's interest and tell the app to show the
    // waitlist confirmation instead of opening the payment sheet.
    const cap = capacityState();
    if (cap.full) {
      const { already } = joinWaitlist(cid, { planId, sizeKey, communityId });
      return res.status(200).json({ waitlisted: true, reason: cap.reason, already });
    }

    let amountPaise = size.pricePaise; // one month, upfront (R1); tax-inclusive, as displayed

    // R16: an optional subscription-only coupon comes off the first month. A cart/launch coupon is
    // refused here (wrong scope); the code is redeemed only when the payment is captured.
    let couponCode = null;
    if (req.body.couponCode) {
      const vc = validateCoupon(cid, req.body.couponCode, amountPaise, 'SUBSCRIPTION');
      if (vc.error) throw fail(vc.error.status, vc.error.code, vc.error.message);
      amountPaise -= couponDiscount(vc.coupon, amountPaise);
      if (amountPaise <= 0)
        throw fail(
          422,
          'COUPON_FREE_UNSUPPORTED',
          'That code makes the month free — we can’t apply a full-price coupon at enrolment yet.',
        );
      couponCode = vc.coupon.code;
    }

    // Mint a payment intent. The enrolment details ride on the intent's meta; capture.js reads them
    // to build the subscription once the money lands (and refunds to wallet if they are ever lost).
    const pay = createPayment(cid, {
      purpose: 'SUBSCRIPTION',
      amountPaise,
      meta: { planId, sizeKey, communityId, couponCode },
    });
    if (razorpayEnabled) {
      let rzOrder;
      try {
        rzOrder = await createRazorpayOrder({
          amountPaise,
          receipt: pay.id,
          notes: { purpose: 'SUBSCRIPTION', planId, sizeKey, customerId: cid },
        });
      } catch (e) {
        throw fail(
          /** @type {any} */ (e)?.status === 504 ? 504 : 502,
          'PAYMENT_START_FAILED',
          'We couldn’t start the payment. No money was taken — please try again.',
        );
      }
      setGatewayOrderId(pay, rzOrder.id);
    }
    res.status(201).json({
      paymentIntent: {
        paymentId: pay.id,
        // Only advertise a gateway order the gateway actually issued (see the order route): the
        // placeholder id createPayment always stamps would open the SDK against a non-existent order.
        razorpayOrderId: razorpayEnabled ? pay.razorpayOrderId : null,
        keyId: razorpayKeyId,
        amountPaise: String(amountPaise),
        description: `${plan.name} — monthly microgreens`,
      },
    });
  }),
);

/**
 * POST /subscriptions/:id/renew — one-tap renewal (M9/R12). Like enrol, it mints a payment intent
 * for the next month; capture.js EXTENDS this same subscription with next month's boxes. Only a
 * subscription that is in its renewal window may renew (the `renewable` flag on /mine gates the
 * button). Charged at today's price for the size.
 */
subscriptionsRouter.post(
  '/:id/renew',
  asyncHandler(async (req, res) => {
    const cid = req.customerId;
    const sub = getById(req.params.id);
    if (!sub || sub.customerId !== cid) throw fail(404, 'NOT_FOUND', 'Subscription not found.');
    if (sub.status !== 'Active' || renewalStatus(sub).phase === 'none')
      throw fail(409, 'NOT_RENEWABLE', 'This subscription is not ready to renew yet.');
    const plan = customerPacks().find((p) => p.id === sub.planId);
    const size = plan?.sizes.find((s) => s.key === sub.sizeKey);
    if (!plan || !size)
      throw fail(422, 'PLAN_NOT_FOUND', 'That pack is no longer available to renew.');
    const amountPaise = size.pricePaise; // today's monthly price for the size (R21)

    const pay = createPayment(cid, {
      purpose: 'SUBSCRIPTION',
      amountPaise,
      meta: { renewSubscriptionId: sub.id, planId: sub.planId, sizeKey: sub.sizeKey },
    });
    if (razorpayEnabled) {
      let rzOrder;
      try {
        rzOrder = await createRazorpayOrder({
          amountPaise,
          receipt: pay.id,
          notes: { purpose: 'SUBSCRIPTION', renew: sub.id, customerId: cid },
        });
      } catch (e) {
        throw fail(
          /** @type {any} */ (e)?.status === 504 ? 504 : 502,
          'PAYMENT_START_FAILED',
          'We couldn’t start the payment. No money was taken — please try again.',
        );
      }
      setGatewayOrderId(pay, rzOrder.id);
    }
    res.status(201).json({
      paymentIntent: {
        paymentId: pay.id,
        razorpayOrderId: razorpayEnabled ? pay.razorpayOrderId : null,
        keyId: razorpayKeyId,
        amountPaise: String(amountPaise),
        description: `${plan.name} — renew monthly microgreens`,
      },
    });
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
  .refine((b) => b.action !== 'changeSize' || b.sizeKey != null, {
    message: 'changeSize needs a sizeKey',
  });

subscriptionsRouter.patch(
  '/:id',
  validateBody(PatchBody),
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const cid = req.customerId;

    // Change-size collects money (R7): a larger size is charged the pro-rata difference up front and
    // only applied on capture (capture.js); a smaller size applies now and credits the difference to
    // the wallet. A no-op change just applies.
    if (req.body.action === 'changeSize') {
      const q = quoteSizeChange(id, cid, req.body.sizeKey);
      if (q.error) throw fail(q.error.status, q.error.code, q.error.message);
      if (q.diffPaise > 0) {
        const pay = createPayment(cid, {
          purpose: 'SUBSCRIPTION',
          amountPaise: q.diffPaise,
          meta: { changeSizeSubscriptionId: id, sizeKey: req.body.sizeKey },
        });
        if (razorpayEnabled) {
          let rzOrder;
          try {
            rzOrder = await createRazorpayOrder({
              amountPaise: q.diffPaise,
              receipt: pay.id,
              notes: { purpose: 'SUBSCRIPTION', changeSize: id, customerId: cid },
            });
          } catch (e) {
            throw fail(
              /** @type {any} */ (e)?.status === 504 ? 504 : 502,
              'PAYMENT_START_FAILED',
              'We couldn’t start the payment. No money was taken — please try again.',
            );
          }
          setGatewayOrderId(pay, rzOrder.id);
        }
        return res.status(201).json({
          priceDiffPaise: q.diffPaise,
          paymentIntent: {
            paymentId: pay.id,
            razorpayOrderId: razorpayEnabled ? pay.razorpayOrderId : null,
            keyId: razorpayKeyId,
            amountPaise: String(q.diffPaise),
            description: 'Microgreens — larger box, pro-rated difference',
          },
        });
      }
      const applied = changeSize(id, cid, req.body.sizeKey);
      if (applied.error)
        throw fail(applied.error.status, applied.error.code, applied.error.message);
      if (q.diffPaise < 0) {
        ledgerPush(
          cid,
          'CREDIT',
          -q.diffPaise,
          'REFUND',
          `subscription:${id}`,
          'Microgreens size changed — difference returned to your wallet',
          { idempotencyKey: `sub-size:${id}:${q.fromSize}->${q.toSize}` },
        );
      }
      return res.json({
        subscription: view(applied.subscription),
        priceDiffPaise: applied.priceDiffPaise,
      });
    }

    let r;
    switch (req.body.action) {
      case 'skip':
        r = skipBox(id, cid, req.body.boxNumber);
        break;
      case 'pause':
        r = pause(id, cid);
        break;
      case 'resume':
        r = resume(id, cid, req.body.resumeDate);
        break;
      default:
        throw fail(422, 'VALIDATION', 'Unknown action.');
    }
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    res.json({
      subscription: view(r.subscription),
      ...(r.priceDiffPaise != null ? { priceDiffPaise: r.priceDiffPaise } : {}),
    });
  }),
);

subscriptionsRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const cid = req.customerId;
    const r = await cancel(req.params.id, cid);
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    // Credit the un-sown boxes back to the wallet (R8/R13), the same ledger as an order refund.
    // cancel() already refuses a second cancel, and the idempotency key is a second guard, so a
    // retry or a late duplicate never double-credits.
    if (r.refundPaise > 0) {
      ledgerPush(
        cid,
        'CREDIT',
        r.refundPaise,
        'REFUND',
        `subscription:${r.subscription.id}`,
        'Microgreens subscription cancelled — un-sown boxes refunded to your wallet',
        { idempotencyKey: `sub-cancel:${r.subscription.id}` },
      );
    }
    res.json({
      subscription: view(r.subscription),
      refundPaise: r.refundPaise,
      delivering: r.delivering,
    });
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
    const r = recordFeedback(req.params.id, req.customerId, {
      rating: req.body.rating,
      comment: req.body.comment,
    });
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message);
    res.json({ ok: true });
  }),
);
