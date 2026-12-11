/**
 * Rapture7 WP-13 — the staff taps behind the farm-to-door tracker:
 *   POST /orders/harvest        one tap per farm batch for a morning, with a note and a photo
 *   GET  /orders/harvest?date=  the batches tapped for a morning
 *   POST /orders/:id/short      an item short at packing → the customer's checkout choice
 *   POST /orders/running-late   "We're running a little late this morning" to that morning's
 *                               households not yet delivered (once per morning and community)
 * Mounted before the orders router so /orders/harvest is not read as an order id.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import {
  applyOrderRemoval,
  getOrder,
  listOrders,
  patchOrder,
  projectOrderRemoval,
} from '../../store.js';
import { ledgerPush } from '../../customer-store.js';
import { getOps, putOps } from '../../ops-store.js';
import { emitNotification } from '../../lib/notify.js';
import { track } from '../../lib/events.js';
import { recordRefundReason } from '../../lib/refund-reasons.js';
import { recordAction } from '../../lib/audit.js';
import { harvestBatches, ordersForBatch, recordHarvest } from '../../lib/tracker.js';
import {
  allowedImageTypes,
  assertRealImage,
  storageEnabled,
  uploadIssuePhoto,
} from '../../lib/storage.js';
import { todayISO } from '../../lib/dates.js';

export const adminTrackerRouter = Router();
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const staffName = (req) => req.staff?.email || req.staff?.name || null;

adminTrackerRouter.get(
  '/orders/harvest',
  asyncHandler(async (req, res) => {
    const date = ISO.test(String(req.query.date || '')) ? String(req.query.date) : todayISO();
    const orders = listOrders();
    res.json({
      date,
      batches: harvestBatches(date).map((b) => ({
        ...b,
        photo: !!b.photo,
        orders: orders.filter(
          (o) =>
            o.deliveryDate === date &&
            ['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(o.status) &&
            (b.farmKey === 'all' || ordersForBatch([{ ...o, status: 'CONFIRMED' }], b).length > 0),
        ).length,
      })),
    });
  }),
);

adminTrackerRouter.post(
  '/orders/harvest',
  validateBody(
    z.object({
      date: z.string().regex(ISO, 'Pick the delivery morning.'),
      farm: z.string().trim().max(60).optional().nullable(),
      note: z.string().trim().max(160).optional().nullable(),
      photo: z
        .object({
          contentType: z.enum(/** @type {any} */ (allowedImageTypes)),
          dataBase64: z.string().min(1).max(9_000_000),
        })
        .optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    let photo = null;
    if (req.body.photo) {
      if (!storageEnabled) throw fail(501, 'STORAGE_OFF', 'Photo storage is not configured yet.');
      const buffer = Buffer.from(req.body.photo.dataBase64, 'base64');
      if (!buffer.length) throw fail(422, 'VALIDATION', 'The photo is empty.');
      if (buffer.length > 6 * 1024 * 1024)
        throw fail(413, 'TOO_LARGE', 'The photo must be under 6 MB.');
      assertRealImage(buffer, req.body.photo.contentType);
      photo = await uploadIssuePhoto({
        buffer,
        contentType: req.body.photo.contentType,
        orderId: `harvest-${req.body.date}`,
      });
    }
    const batch = await recordHarvest(
      { date: req.body.date, farm: req.body.farm, note: req.body.note, photo, by: staffName(req) },
      listOrders(),
    );
    await recordAction({
      staff: req.staff,
      action: 'HARVEST_TAPPED',
      target: batch.id,
      details: { farm: batch.farm, note: batch.note, photo: !!batch.photo },
    });
    res.status(201).json({ batch: { ...batch, photo: !!batch.photo } });
  }),
);

adminTrackerRouter.post(
  '/orders/:id/short',
  validateBody(
    z.object({
      productId: z.string().min(1).max(60),
      // What went in its place, when the customer chose "something similar".
      replacement: z.string().trim().max(60).optional().nullable(),
      refund: z.boolean().optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const order = getOrder(req.params.id);
    if (!order) throw fail(404, 'NOT_FOUND', 'Order not found');
    if (!['CONFIRMED', 'PACKING'].includes(order.status))
      throw fail(409, 'NOT_PACKING', 'Items can be marked short only before the order goes out.');
    const line = (order.items || []).find((i) => i.productId === req.body.productId && !i.free);
    if (!line) throw fail(422, 'NOT_IN_ORDER', 'That item is not in this order.');
    if ((order.timeline || []).some((t) => t?.short?.productId === line.productId))
      throw fail(409, 'ALREADY_SHORT', 'That item is already marked short.');
    // Nothing similar on hand: staff may refund instead (`refund: true`).
    const wantsReplace = order.address?.onShort === 'REPLACE' && !req.body.refund;
    if (wantsReplace && !req.body.replacement)
      throw fail(
        422,
        'NEEDS_REPLACEMENT',
        'This customer asked for something similar. Say what went in its place, or refund it if there is nothing similar.',
      );
    const replace = wantsReplace;
    const at = new Date().toISOString();
    let updated;
    let refundedPaise = 0;
    if (replace) {
      updated = patchOrder(order.id, (o) => {
        o.timeline.push({
          status: o.status,
          at,
          note: 'item short',
          short: {
            productId: line.productId,
            name: line.name,
            outcome: 'REPLACED',
            replacedWith: req.body.replacement,
          },
        });
      });
    } else {
      // The quantity to KEEP: none of it.
      const change = [{ productId: line.productId, quantity: '0' }];
      const proj = projectOrderRemoval(order, change);
      if (!proj.removed.length) throw fail(422, 'NOT_IN_ORDER', 'That item is not in this order.');
      if (proj.items.filter((l) => !l.free).length === 0)
        throw fail(
          422,
          'WOULD_EMPTY',
          'This is the only item in the order. Cancel the order instead, so the customer is refunded in full.',
        );
      // Paid online or from the wallet: the money goes to the wallet at once. Cash: off the bill.
      refundedPaise = order.paymentMethod === 'COD' ? 0 : proj.deltaPaise;
      applyOrderRemoval(order.id, change, { refundedPaise });
      updated = patchOrder(order.id, (o) => {
        o.timeline.push({
          status: o.status,
          at,
          note: 'item short',
          short: {
            productId: line.productId,
            name: line.name,
            outcome: 'REFUNDED',
            refundedPaise,
          },
        });
      });
      if (refundedPaise > 0 && order.customerId) {
        ledgerPush(
          order.customerId,
          'CREDIT',
          refundedPaise,
          'REFUND',
          order.orderNumber,
          `${line.name} was short — ${order.orderNumber}`,
          { idempotencyKey: `short:${order.id}:${line.productId}` },
        );
        await recordRefundReason({
          order: updated,
          kind: 'COMPLAINT_REFUND',
          reason: 'ITEM_MISSING',
          note: 'Short at packing',
          amountPaise: refundedPaise,
          items: [{ name: line.name, quantity: line.quantity }],
          staff: req.staff,
          soft: true,
        });
      }
    }
    track(
      'item_short',
      {
        order_id: order.id,
        product_id: line.productId,
        outcome: replace ? 'REPLACED' : 'REFUNDED',
        refunded_paise: refundedPaise,
      },
      { customerId: order.customerId || null },
    );
    await recordAction({
      staff: req.staff,
      action: 'ITEM_SHORT',
      target: order.orderNumber,
      details: { productId: line.productId, outcome: replace ? 'REPLACED' : 'REFUNDED' },
    });
    // The customer hears it in the "on its way" message (lib/notify.js), not as a separate buzz.
    res.json({
      order: { id: updated.id, totalPaise: String(updated.totalPaise) },
      refundedPaise: String(refundedPaise),
    });
  }),
);

adminTrackerRouter.post(
  '/orders/running-late',
  validateBody(
    z.object({
      date: z.string().regex(ISO).optional(),
      communityId: z.string().max(60).optional().nullable(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const date = req.body.date || todayISO();
    const community = req.body.communityId || null;
    const id = `${date}:${community || 'all'}`;
    if (getOps('lateNotice', id) || (community && getOps('lateNotice', `${date}:all`)))
      throw fail(
        409,
        'ALREADY_SENT',
        'The running-late message has already gone out for this morning.',
      );
    const orders = listOrders().filter(
      (o) =>
        o.deliveryDate === date &&
        ['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY'].includes(o.status) &&
        (!community || o.address?.communityId === community),
    );
    // Tracker row 157: this said "Every order for this morning is delivered" whenever the list was
    // empty, including the usual case of there being no deliveries today at all (the orders on the
    // board were for tomorrow). Say which it is.
    if (!orders.length) {
      const dueToday = listOrders().some(
        (o) =>
          o.deliveryDate === date &&
          o.status === 'DELIVERED' &&
          (!community || o.address?.communityId === community),
      );
      throw fail(
        422,
        'NOBODY_WAITING',
        dueToday
          ? 'Every order for this morning is already delivered, so there is nobody to tell.'
          : 'No deliveries are due this morning, so there is nobody to tell. Use this on a delivery morning.',
      );
    }
    await putOps('lateNotice', id, {
      date,
      communityId: community,
      sent: orders.length,
      at: new Date().toISOString(),
      by: staffName(req),
    });
    let sent = 0;
    for (const o of orders) {
      if (!o.customerId) continue;
      emitNotification(o.customerId, {
        type: 'ORDER_LATE',
        title: 'Running a little late',
        body: 'We’re running a little late this morning. Sorry; we’ll be with you shortly.',
        data: { orderId: o.id, orderNumber: o.orderNumber, action: 'track' },
      });
      track('order_late_notice_sent', { order_id: o.id }, { customerId: o.customerId });
      sent += 1;
    }
    await recordAction({
      staff: req.staff,
      action: 'RUNNING_LATE_SENT',
      target: id,
      details: { sent },
    });
    res.json({ sent });
  }),
);
