/**
 * Admin orders + fulfilment.
 *   GET   /admin/orders?status=&communityId=&date=&window=&q=   filtered list + status counts
 *   GET   /admin/orders/:id                                     one order
 *   PATCH /admin/orders/:id/status   { status }                 advance fulfilment state
 *   GET   /admin/orders/export.csv?type=packing|manifest&...    CSV for the packing bench / driver
 *
 * The CSV is built here (no dependency) so exports work the moment the API runs. Fulfilment is the
 * operator's highest-leverage screen, so status transitions are validated against a state machine.
 */
import { gateForCategory } from '../../lib/category-gates.js';
import { Router } from 'express';
import { rewardReferral } from '../../lib/growth.js';
import { track, trackDelivered } from '../../lib/events.js';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import { codDuePaise, issueAdmin, orderAdmin, orderIsStale } from '../../serialize.js';
import {
  allowedImageTypes,
  assertRealImage,
  linkOrderIssuePhotos,
  storageEnabled,
  uploadIssuePhoto,
} from '../../lib/storage.js';
import { baseUrlOf } from '../../lib/media.js';
import {
  createOrder,
  nextOrderNumber,
  getOrder,
  listOrders,
  listProducts,
  patchOrder,
  updateOrderStatus,
  completeDelivery,
  unlockDeliveryCode,
  doorCodeRequired,
  listOrderIssues,
  openIssueCount,
  resolveOrderIssue,
} from '../../store.js';
import { getProduct, listCommunities } from '../../store.js';
import {
  getCustomer,
  capturedPaymentForOrder,
  refundablePaymentsForOrder,
} from '../../customer-store.js';
import {
  notifyComplaintResolved,
  notifyOrderOnTheWay,
  waOrderPacked,
  waOrderDelivered,
  waOrderCancelled,
  waRefundInitiated,
  waFeedbackInvite,
} from '../../lib/notify-whatsapp.js';
import { emitNotification, COPY } from '../../lib/notify.js';
import { deliveredCopyWithOffer } from '../../lib/nudges.js';
import { communityWindows } from '../../lib/windows.js';
import { cancelOrder } from '../../lib/order-lifecycle.js';
import { trackStage } from '../../lib/tracker.js';
import { listActions, recordAction } from '../../lib/audit.js';
import { redactForStaff } from '../../lib/contact-policy.js';
import { customerKeyOf, orderNumbers } from '../../lib/customer-history.js';
import { IS_PROD } from '../../lib/env.js';
import { assertMayCancelOrders } from './auth.js';
import { bagBalances, bagSettings, bagsForOrder, recordBags, BAG_MAX } from '../../lib/bags.js';
import {
  RefundReasonInput,
  checkRefundReason,
  recordRefundReason,
  refundReasonOptions,
  refundReasonsForOrder,
} from '../../lib/refund-reasons.js';
import { onTimeOf } from '../../lib/delivery-timing.js';

// Orders snapshot the customer name at order time; show the customer's CURRENT name in the operator
// panel so a profile rename reflects everywhere (falls back to the snapshot for guest/seed orders).
const liveName = (o) => {
  const c = o?.customerId ? getCustomer(o.customerId) : null;
  return c?.name ? { ...o, customerName: c.name } : o;
};
/** liveName, then only the contact details this staff member may see (review #33 / #34). */
const viewFor = (req) => {
  const today = todayISO();
  return (o) => redactForStaff(liveName(o), req.staff, today);
};
import { todayISO, addDaysISO, weekdayOf } from '../../lib/dates.js';
import { formatINR } from '../../lib/money.js';
import { csvEscape } from '../../lib/csv.js';
import { unitLabel } from '../../lib/i18n.js';
import { buildWorkbook, rupees, sendWorkbook } from '../../lib/xlsx.js';
import { setTestMark, testStatus, testSummary } from '../../lib/test-data.js';

export const adminOrdersRouter = Router();

// ── WP-7 clean numbers: test orders and households ────────────────────────────────────────────
adminOrdersRouter.get(
  '/test-data',
  asyncHandler(async (_req, res) => res.json(testSummary())),
);

const TestBody = z.object({ test: z.boolean(), note: z.string().trim().max(200).optional() });

adminOrdersRouter.post(
  '/orders/:id/test',
  validateBody(TestBody),
  asyncHandler(async (req, res) => {
    const order = getOrder(String(req.params.id));
    if (!order) throw fail(404, 'NOT_FOUND', 'No such order.');
    const mark = await setTestMark('order', order.id, req.body.test, {
      by: req.staff?.email || 'admin',
      note: req.body.note || '',
    });
    await recordAction({
      staff: req.staff,
      action: 'ORDER_TEST_MARKED',
      target: order.id,
      details: { test: mark.test },
    });
    res.json({ id: order.id, ...testStatus(order) });
  }),
);

adminOrdersRouter.post(
  '/households/:key/test',
  validateBody(TestBody),
  asyncHandler(async (req, res) => {
    const key = String(req.params.key || '').slice(0, 80);
    if (!key) throw fail(400, 'BAD_KEY', 'Which household?');
    const mark = await setTestMark('household', key, req.body.test, {
      by: req.staff?.email || 'admin',
      note: req.body.note || '',
    });
    await recordAction({
      staff: req.staff,
      action: 'HOUSEHOLD_TEST_MARKED',
      target: key,
      details: { test: mark.test },
    });
    res.json({ key, test: mark.test });
  }),
);

/** @type {[string, ...string[]]} */
const STATUSES = [
  'PENDING_PAYMENT',
  'CONFIRMED',
  'PACKING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'CANCELLED',
  'PAYMENT_FAILED',
];

/**
 * Allowed next states — the fulfilment state machine. PAYMENT_FAILED can only be cancelled: its
 * wallet money has already been returned, so "confirming" it from the board would deliver an order
 * nobody paid for and (before the shared cancel path) refunded that money a second time on cancel.
 */
const NEXT = {
  PENDING_PAYMENT: ['CONFIRMED', 'CANCELLED', 'PAYMENT_FAILED'],
  CONFIRMED: ['PACKING', 'CANCELLED'],
  PACKING: ['OUT_FOR_DELIVERY', 'CONFIRMED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'PACKING'],
  DELIVERED: [],
  CANCELLED: [],
  PAYMENT_FAILED: ['CANCELLED'],
};

/**
 * Can this order be confirmed by hand?
 *
 * PENDING_PAYMENT → CONFIRMED had no payment check, so an operator could confirm an order nobody
 * had paid for. Worse than free goods: if the gateway capture then landed, capture.js would find
 * the order no longer PENDING_PAYMENT, treat the money as orphaned and credit the full amount to
 * the customer's wallet. Goods given away AND store credit issued, from one click.
 *
 * COD is legitimately confirmed with nothing captured — the money arrives at the door. Anything
 * else needs a captured payment, or a wallet-covered order where the gateway leg was zero.
 */
function mayConfirmUnpaid(order) {
  if (order.paymentMethod === 'COD') return true;
  if (Number(order.gatewayAmountPaise || 0) === 0) return true; // fully covered by wallet
  return !!capturedPaymentForOrder(order.id);
}

/**
 * Is this a move to the state the order is already in?
 *
 * Review #8 (21 Nov 2026): the state machine let "X → X" through, and a repeat is not harmless —
 * OUT_FOR_DELIVERY → OUT_FOR_DELIVERY minted a NEW door code (so the one the customer had already
 * been sent stopped working at the door) and every repeat re-sent the push and WhatsApp. A double
 * tap on the board, or a community swept twice, did exactly that. A repeat now changes nothing and
 * tells nobody.
 *
 * The one repeat kept on purpose: an order that went out while door codes were switched off has no
 * code, and completeDelivery's DELIVERY_OTP_MISSING tells the operator to "send it out for delivery
 * again to issue one". That re-dispatch still mints a code and notifies, because there is no code
 * yet to break.
 */
function isRepeat(o, status) {
  if (o.status !== status) return false;
  if (status === 'OUT_FOR_DELIVERY' && !o.deliveryOtp && doorCodeRequired(o)) return false;
  return true;
}

/** Every transition INTO CANCELLED goes through the shared cancel path (refund + coupon release). */
function transition(orderId, status) {
  if (status === 'CANCELLED') return cancelOrder(orderId).order;
  return updateOrderStatus(orderId, status);
}

/**
 * Build List row 5: why money went back, stored against the order the moment it does. Written
 * soft — the cancellation (and its refund) has already happened, and a reporting record must not
 * turn a done refund into an error on the operator's screen. Never throws.
 * @param {any} req
 * @param {any} order  the order as it now stands
 * @param {{ reason: string, note?: string|null }} picked  from checkRefundReason
 * @param {{ kind?: any, amountPaise?: number|null }} [extra]
 */
function keepRefundReason(req, order, picked, { kind = 'CANCEL', amountPaise = null } = {}) {
  if (!order || !picked) return;
  recordRefundReason({
    order,
    kind,
    reason: picked.reason,
    note: picked.note,
    amountPaise,
    staff: req.staff,
    soft: true,
  }).catch((e) =>
    // eslint-disable-next-line no-console
    console.error('[refund-reason] not saved:', e?.message || e),
  );
}

/** One order as the console sees it, with its bags, refund reasons and on-time answer (row 4/5). */
function orderDetail(req, o) {
  return {
    ...orderAdmin(viewFor(req)(o)),
    test: testStatus(o).test,
    testWhy: testStatus(o).why,
    bags: bagsForOrder(o.id),
    householdBagsHeld: bagBalances().get(customerKeyOf(o))?.held ?? 0,
    refundReasons: refundReasonsForOrder(o.id),
    onTime: onTimeOf(o),
  };
}

function applyFilters(orders, q) {
  return orders.filter((o) => {
    if (q.status && o.status !== q.status) return false;
    if (q.communityId && o.address?.communityId !== q.communityId) return false;
    if (q.date && o.deliveryDate !== q.date) return false;
    if (q.window && o.window !== q.window) return false;
    // WP-7: test=hide leaves test orders out, test=only shows nothing else.
    if (q.test === 'hide' && testStatus(o).test) return false;
    if (q.test === 'only' && !testStatus(o).test) return false;
    if (q.q) {
      const hay =
        `${o.orderNumber} ${o.customerName} ${o.mobile} ${o.address?.block || ''} ${o.address?.flat || ''}`.toLowerCase();
      if (!hay.includes(String(q.q).toLowerCase())) return false;
    }
    return true;
  });
}

adminOrdersRouter.get(
  '/orders',
  asyncHandler(async (req, res) => {
    const all = listOrders();
    const filtered = applyFilters(all, req.query);
    const counts = {};
    for (const s of STATUSES) counts[s] = 0;
    for (const o of all) counts[o.status] = (counts[o.status] || 0) + 1;
    // "Cancel requests" and "Past delivery day" are views across ALL orders rather than one status,
    // and the console used to count them from whatever the current filter had returned. Pick any
    // other tab and the client no longer holds every order, so it could not count them and hid the
    // number — which reads as the count being broken rather than withheld. Counted here, where the
    // unfiltered list already is.
    // IST business day, not the UTC date — see orderAdmin (review #19, 21 Nov 2026).
    const today = todayISO();
    counts.CANCEL_REQUESTED = all.filter(
      (o) => o.cancelRequested && !['CANCELLED', 'DELIVERED'].includes(o.status),
    ).length;
    counts.STALE = all.filter((o) => orderIsStale(o, today)).length;
    // Which of the customer's orders each one is — 1st, 2nd, 12th — worked out across the WHOLE
    // book, not the filtered slice, so a number means the same thing on every tab.
    //
    // `firstOrder` (the "new customer" badge) is taken from the same count rather than from the flag
    // frozen on the order when it was created. That flag asks "was there any earlier order?", and an
    // abandoned checkout is an earlier order to it — so a customer whose first payment failed, and
    // who tried again and succeeded, was never marked new and never got their welcome. Counting
    // only orders that were really placed gives the badge to the right one.
    const nos = orderNumbers(all);
    const view = viewFor(req);
    // Bags (Build List row 4): each order's own count, and what the household already holds — the
    // driver sees it at the door. One pass over the records for the whole list.
    const held = bagBalances();
    res.json({
      orders: linkOrderIssuePhotos(
        filtered.map((o) => {
          const no = nos.get(o.id);
          const t = testStatus(o);
          return {
            ...orderAdmin(view(o)),
            // WP-7: a test order is packed like any other, but carries a badge and stays out of reports
            test: t.test,
            testWhy: t.why,
            firstOrder: no?.n === 1,
            customerOrderNo: no?.n ?? null,
            customerOrders: no?.of ?? null,
            bags: bagsForOrder(o.id),
            householdBagsHeld: held.get(customerKeyOf(o))?.held ?? 0,
          };
        }),
        baseUrlOf(req),
      ),
      total: filtered.length,
      counts,
      statuses: STATUSES,
    });
  }),
);

/**
 * DEV: fabricate a realistic incoming order and drop it on the board as CONFIRMED, so auto-listing
 * can be seen without the customer app wired in. When Adnan's POST /orders transaction lands, real
 * orders flow through the same createOrder() and appear here identically. Not a contract route.
 */
const NAMES = [
  'Sneha Reddy',
  'Arjun Mehta',
  'Fatima Begum',
  'Ravi Teja',
  'Lakshmi Prasad',
  'Deepak Rao',
  'Imran Khan',
  'Kavya Nair',
  'Rahul Verma',
  'Ananya Rao',
];
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
adminOrdersRouter.post(
  '/orders/simulate',
  asyncHandler(async (req, res) => {
    // Demo-only: fabricates an order with a random mobile. In production it would persist fake
    // orders into the real table, so it does not exist there.
    if (IS_PROD) throw fail(404, 'NOT_FOUND', 'Not available in production.');
    const community = pick(listCommunities().filter((c) => c.isActive !== false));
    const products = listProducts().filter((p) => p.isActive !== false);
    const n = 3 + Math.floor(Math.random() * 4);
    const chosen = [...products].sort(() => Math.random() - 0.5).slice(0, n);
    const lines = chosen.map((p) => [
      p.id,
      Number(p.increment) * (1 + Math.floor(Math.random() * 3)),
    ]);
    // next serviceable day for this community
    let deliveryDate = todayISO();
    for (let i = 1; i <= 14; i += 1) {
      const d = addDaysISO(todayISO(), i);
      if (community.deliveryDays.includes(weekdayOf(d))) {
        deliveryDate = d;
        break;
      }
    }
    const orderNumber = await nextOrderNumber();
    const order = createOrder({
      orderNumber,
      customerName: pick(NAMES),
      mobile: `9${Math.floor(100000000 + Math.random() * 899999999)}`,
      communityId: community.id,
      block: pick(community.blocks),
      flat: `${1 + Math.floor(Math.random() * 15)}0${1 + Math.floor(Math.random() * 8)}`,
      window: pick(['MORNING', 'EVENING']), // demo rows only — real orders carry the community's own keys
      deliveryDate,
      status: 'CONFIRMED',
      lines,
    });
    res
      .status(201)
      .json({ order: linkOrderIssuePhotos(orderAdmin(viewFor(req)(order)), baseUrlOf(req)) });
  }),
);

/** "OUT_FOR_DELIVERY" → "Out for delivery": a stored code as words, for a sheet people read. */
const inWords = (code) =>
  String(code || '')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

/** "Tue 8 Dec 2026" for a stored YYYY-MM-DD delivery date. */
const dayWords = (iso) =>
  /^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))
    ? new Date(`${iso}T00:00:00Z`)
        .toLocaleDateString('en-IN', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'UTC',
        })
        .replace(/,/g, '')
    : '';

/** Each order's window by the name its own community gives it ("Morning", not "MORNING"). */
function windowNamer() {
  const names = new Map();
  for (const c of listCommunities())
    for (const w of communityWindows(c)) names.set(`${c.id}|${w.key}`, w.label);
  return (o) => names.get(`${o.address?.communityId}|${o.window}`) || inWords(o.window);
}

/**
 * The orders a packing sheet or manifest covers, earliest delivery day first.
 *
 * Neither screen sends a date, so the file holds every open order — tomorrow's and next week's
 * with today's. Each row therefore says which day it is for, and the days are kept together
 * (sweep 8 Dec 2026): the sheet had no date on it anywhere but the file name, which was today's.
 */
function ordersToExport(req) {
  // A packing sheet or a manifest is for what still has to be packed or driven. With no status
  // asked for, it used to carry every order ever delivered and every unpaid one as well.
  const OPEN = ['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY'];
  return applyFilters(listOrders(), req.query)
    .filter((o) =>
      req.query.status
        ? !['CANCELLED', 'PAYMENT_FAILED'].includes(o.status)
        : OPEN.includes(o.status),
    )
    .sort((a, b) => String(a.deliveryDate).localeCompare(String(b.deliveryDate)))
    .map(viewFor(req));
}

/**
 * Packing sheet and driver manifest as a real spreadsheet. The packing sheet is one row per LINE
 * (what to put in the bag); the manifest is one row per ORDER (what the driver carries and, once
 * cash on delivery is on, what to collect at the door).
 */
adminOrdersRouter.get(
  '/orders/export.xlsx',
  asyncHandler(async (req, res) => {
    const type = req.query.type === 'manifest' ? 'manifest' : 'packing';
    const orders = ordersToExport(req);
    // Recorded BEFORE the file leaves, and waited for: no record, no list of names and flats.
    await auditExport(req, type, orders.length);
    const windowOf = windowNamer();

    const sheet =
      type === 'manifest'
        ? {
            name: 'Manifest',
            columns: [
              { header: 'Delivery date', key: 'date', width: 17 },
              { header: 'Order', key: 'order', width: 14 },
              { header: 'Customer', key: 'customer', width: 20 },
              { header: 'Mobile', key: 'mobile', width: 15 },
              { header: 'Community', key: 'community', width: 22 },
              { header: 'Block', key: 'block', width: 12 },
              { header: 'Flat', key: 'flat', width: 10 },
              { header: 'Window', key: 'window', width: 12 },
              { header: 'Items', key: 'items', width: 8 },
              { header: 'Total', key: 'total', width: 14, money: true },
              { header: 'Pay', key: 'method', width: 10 },
              { header: 'COLLECT', key: 'collect', width: 14, money: true },
              { header: 'Status', key: 'status', width: 18 },
              // What the customer asked for. On the driver's sheet because they are the one who
              // has to act on it — "leave with the guard", a gate code, "call on arrival".
              { header: 'Instructions', key: 'note', width: 34 },
            ],
            rows: orders.map((o) => ({
              date: dayWords(o.deliveryDate),
              order: o.orderNumber,
              customer: o.customerName,
              mobile: o.mobile,
              community: o.address?.communityName,
              block: o.address?.block,
              flat: o.address?.flat,
              window: windowOf(o),
              items: o.items.length,
              total: rupees(o.totalPaise),
              method: o.paymentMethod === 'COD' ? 'CASH' : 'Paid',
              // The figure the person at the door actually asks for: blank on a prepaid order so
              // nobody collects twice, and blank again once a cash order has been settled.
              collect: rupees(codDuePaise(o)),
              status: inWords(o.status),
              note: o.deliveryNote || '',
            })),
          }
        : {
            name: 'Packing',
            columns: [
              { header: 'Delivery date', key: 'date', width: 17 },
              { header: 'Order', key: 'order', width: 14 },
              { header: 'Customer', key: 'customer', width: 20 },
              { header: 'Community', key: 'community', width: 22 },
              { header: 'Block', key: 'block', width: 12 },
              { header: 'Flat', key: 'flat', width: 10 },
              { header: 'Window', key: 'window', width: 12 },
              { header: 'Product', key: 'product', width: 26 },
              { header: 'Qty', key: 'qty', width: 10, qty: true },
              { header: 'Unit', key: 'unit', width: 10 },
              { header: 'Keep cold', key: 'cold', width: 11 },
              { header: 'Note', key: 'note', width: 28 },
            ],
            rows: orders.flatMap((o) =>
              o.items.map((it) => ({
                date: dayWords(o.deliveryDate),
                order: o.orderNumber,
                customer: o.customerName,
                community: o.address?.communityName,
                block: o.address?.block,
                flat: o.address?.flat,
                window: windowOf(o),
                product: it.name,
                qty: Number(it.quantity),
                unit: unitLabel(it.unit, 'en'),
                cold: chilledLine(it) ? 'CHILLED' : '',
                note: it.note || '',
              })),
            ),
          };

    const buf = await buildWorkbook([sheet], { title: `Fooducia ${type}` });
    sendWorkbook(res, buf, `f2f-${type}-${req.query.date || todayISO()}.xlsx`);
  }),
);

adminOrdersRouter.get(
  '/orders/export.csv',
  asyncHandler(async (req, res) => {
    const type = req.query.type === 'manifest' ? 'manifest' : 'packing';
    const orders = ordersToExport(req);
    await auditExport(req, type, orders.length);
    const csv = type === 'manifest' ? manifestCsv(orders) : packingCsv(orders);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="f2f-${type}-${Date.now()}.csv"`);
    res.send(csv);
  }),
);

/**
 * Every note a customer has written on the orders still being worked on, in one place.
 *
 * Both teams need these and neither was seeing them: the buyer needs the per-item notes BEFORE
 * going to the market ("small ones please" changes what you pick up), and the delivery team needs
 * the door instructions. Scattering them across individual order cards meant they were read only by
 * whoever happened to open that order.
 */
adminOrdersRouter.get(
  '/orders/notes',
  asyncHandler(async (req, res) => {
    const live = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY']);
    const orders = listOrders()
      .filter((o) => live.has(o.status))
      .filter((o) => !req.query.date || o.deliveryDate === req.query.date)
      .filter((o) => !req.query.communityId || o.address?.communityId === req.query.communityId)
      .map(liveName);

    const rows = [];
    for (const o of orders) {
      const base = {
        orderId: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        customerName: o.customerName,
        mobile: o.mobile,
        deliveryDate: o.deliveryDate,
        window: o.window,
        community: o.address?.communityName || null,
        communityId: o.address?.communityId || null,
        block: o.address?.block || null,
        flat: o.address?.flat || null,
      };
      // The instruction for the door — what the delivery team acts on.
      if (o.deliveryNote)
        rows.push({ ...base, kind: 'DELIVERY', product: null, note: o.deliveryNote });
      // Per-item notes — what the buyer and the packer act on.
      for (const it of o.items || [])
        if (it.note) rows.push({ ...base, kind: 'ITEM', product: it.name, note: it.note });
    }
    rows.sort((a, b) => String(a.deliveryDate).localeCompare(String(b.deliveryDate)));
    res.json({
      notes: rows,
      counts: {
        total: rows.length,
        item: rows.filter((r) => r.kind === 'ITEM').length,
        delivery: rows.filter((r) => r.kind === 'DELIVERY').length,
      },
    });
  }),
);

/**
 * What the delivery and refund screens need to draw themselves (Build List rows 4 + 5): whether
 * bags are counted and the stepper's starting number, and the refund reasons to pick from. Read
 * by the admin panel and the staff app; nothing personal in it.
 */
adminOrdersRouter.get(
  '/orders/options',
  asyncHandler(async (_req, res) => {
    res.json({
      bags: { ...bagSettings(), max: BAG_MAX },
      refundReasons: refundReasonOptions()
        .filter((o) => o.enabled !== false)
        .map((o) => ({ key: o.key, label: o.label, noteRequired: !!o.noteRequired })),
    });
  }),
);

adminOrdersRouter.get(
  '/orders/:id',
  asyncHandler(async (req, res) => {
    const o = getOrder(req.params.id);
    if (!o) throw fail(404, 'NOT_FOUND', 'Order not found');
    res.json({ order: linkOrderIssuePhotos(orderDetail(req, o), baseUrlOf(req)) });
  }),
);

/**
 * Bags on one order (Build List row 4): the packer's count (`packed`), or a correction to what the
 * driver counted at the door (`out`, `returned`). Any of the three; each 0–20. Operators who work
 * the board (orders / fulfilment) may use it; the View only role cannot (it is a write).
 */
const BagsBody = z
  .object({
    packed: z.number().int().min(0).max(BAG_MAX).optional(),
    out: z.number().int().min(0).max(BAG_MAX).optional(),
    returned: z.number().int().min(0).max(BAG_MAX).optional(),
  })
  .refine((b) => b.packed != null || b.out != null || b.returned != null, {
    message: 'Give at least one bag count.',
  });
adminOrdersRouter.post(
  '/orders/:id/bags',
  validateBody(BagsBody),
  asyncHandler(async (req, res) => {
    if (!bagSettings().enabled)
      throw fail(409, 'BAGS_OFF', 'Bag counting is switched off in Settings.');
    const o = getOrder(req.params.id);
    if (!o) throw fail(404, 'NOT_FOUND', 'Order not found');
    if (['CANCELLED', 'PAYMENT_FAILED', 'PENDING_PAYMENT'].includes(o.status))
      throw fail(409, 'NOT_DELIVERABLE', 'This order is not going out, so it has no bags.');
    // Handed over / collected back describe a door that was reached.
    if ((req.body.out != null || req.body.returned != null) && o.status !== 'DELIVERED')
      throw fail(
        409,
        'NOT_DELIVERED',
        'Bags handed over and collected back are counted at the door, when the order is delivered.',
      );
    await recordBags(o, req.body, { staff: req.staff });
    track(
      'bag_count_recorded',
      {
        order_id: o.id,
        stage: req.body.packed != null ? 'packed' : 'corrected',
        ...(req.body.packed != null ? { bags_packed: req.body.packed } : {}),
        ...(req.body.out != null ? { bags_out: req.body.out } : {}),
        ...(req.body.returned != null ? { bags_returned: req.body.returned } : {}),
      },
      { customerId: o.customerId },
    );
    res.json({ order: linkOrderIssuePhotos(orderDetail(req, getOrder(o.id)), baseUrlOf(req)) });
  }),
);

/**
 * Hand-over at the door.
 *
 * DELIVERED is deliberately NOT reachable through the plain status PATCH any more when a code or
 * cash is outstanding: marking an order delivered from the board would skip the proof entirely.
 */
adminOrdersRouter.post(
  '/orders/:id/deliver',
  validateBody(
    z.object({
      otp: z.string().trim().min(1).max(10).optional(),
      collectedPaise: z.number().int().min(0).optional(),
      // Build List row 4: optional, never blocks the hand-over.
      bagsOut: z.number().int().min(0).max(BAG_MAX).optional(),
      bagsReturned: z.number().int().min(0).max(BAG_MAX).optional(),
      // WP-3: a photo of the bag at the door, for an order the customer asked to be left there.
      doorPhoto: z
        .object({
          contentType: z.enum(/** @type {any} */ (allowedImageTypes)),
          dataBase64: z.string().min(1).max(9_000_000),
        })
        .optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    let doorPhoto = null;
    if (req.body.doorPhoto) {
      const before = getOrder(req.params.id);
      if (!before) throw fail(404, 'NOT_FOUND', 'Order not found');
      if (before.address?.handover !== 'DOOR')
        throw fail(422, 'NOT_DOOR', 'This customer asked for the order to be handed over.');
      if (before.status !== 'OUT_FOR_DELIVERY')
        throw fail(409, 'NOT_OUT_FOR_DELIVERY', 'Send the order out for delivery first.');
      if (!storageEnabled) throw fail(501, 'STORAGE_OFF', 'Photo storage is not configured yet.');
      const buffer = Buffer.from(req.body.doorPhoto.dataBase64, 'base64');
      if (!buffer.length) throw fail(422, 'VALIDATION', 'The photo is empty.');
      if (buffer.length > 6 * 1024 * 1024)
        throw fail(413, 'TOO_LARGE', 'The photo must be under 6 MB.');
      assertRealImage(buffer, req.body.doorPhoto.contentType);
      doorPhoto = await uploadIssuePhoto({
        buffer,
        contentType: req.body.doorPhoto.contentType,
        orderId: before.id,
      });
    }
    const r = completeDelivery(req.params.id, { ...req.body, doorPhoto });
    // The bags counted at the door, saved before the delivered event goes out so it carries
    // bags_returned. Soft: the order IS delivered whatever happens to this record.
    if (
      !r.error &&
      bagSettings().enabled &&
      (req.body.bagsOut != null || req.body.bagsReturned != null)
    ) {
      try {
        await recordBags(
          r.order,
          { out: req.body.bagsOut, returned: req.body.bagsReturned },
          { staff: req.staff, soft: true },
        );
        track(
          'bag_count_recorded',
          {
            order_id: r.order.id,
            stage: 'door',
            ...(req.body.bagsOut != null ? { bags_out: req.body.bagsOut } : {}),
            ...(req.body.bagsReturned != null ? { bags_returned: req.body.bagsReturned } : {}),
          },
          { customerId: r.order.customerId },
        );
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error('[deliver] bag count not saved:', e?.message || e);
      }
    }
    if (r.locked) {
      // The attempt that tripped the lock is the one worth a durable record: who was at the door
      // typing codes, and when (review #30, 21 Nov 2026). The lock is already in force, so a failed
      // audit write is logged rather than allowed to undo it.
      await recordAction({
        staff: req.staff,
        action: 'DELIVERY_CODE_LOCKED',
        target: req.params.id,
        details: { attempts: r.attempts },
      }).catch((e) =>
        // eslint-disable-next-line no-console
        console.error('[deliver] audit of DELIVERY_CODE_LOCKED not saved:', e?.message || e),
      );
    }
    if (r.error) throw fail(r.error.status, r.error.code, r.error.message, r.error.details);
    notifyCustomer(r.order);
    res.json({ order: linkOrderIssuePhotos(orderDetail(req, r.order), baseUrlOf(req)) });
  }),
);

/**
 * Lift a delivery-code lock (review #30). Admins only — see RULES in auth.js; the person typing
 * the codes must not be the one who can reset the count. Audited before it takes effect.
 */
adminOrdersRouter.post(
  '/orders/:id/deliver-unlock',
  asyncHandler(async (req, res) => {
    const o = getOrder(req.params.id);
    if (!o) throw fail(404, 'NOT_FOUND', 'Order not found');
    // Nothing is locked and no wrong code has been counted: there is nothing to lift, so nothing
    // is written to the trail as if a lock had been (sweep 8 Dec 2026).
    if (!o.deliveryOtpLockedAt && !Number(o.deliveryOtpAttempts || 0))
      return res.json({
        order: linkOrderIssuePhotos(orderAdmin(viewFor(req)(o)), baseUrlOf(req)),
        unchanged: true,
      });
    await recordAction({
      staff: req.staff,
      action: 'DELIVERY_CODE_UNLOCKED',
      target: req.params.id,
    });
    const r = unlockDeliveryCode(req.params.id);
    if (!r) throw fail(404, 'NOT_FOUND', 'Order not found');
    res.json({ order: linkOrderIssuePhotos(orderAdmin(viewFor(req)(r.order)), baseUrlOf(req)) });
  }),
);

/**
 * The complaints queue — every reported problem across every order, newest first.
 *
 * This exists because the only way to reach a complaint used to be the order drawer: an operator had
 * to already know which order it was on, or catch the push as it arrived. `?status=OPEN` is what the
 * panel and the staff app both ask for — the ones still waiting on an answer.
 */
adminOrdersRouter.get(
  '/issues',
  asyncHandler(async (req, res) => {
    const status = ['OPEN', 'RESOLVED', 'DECLINED'].includes(String(req.query.status))
      ? /** @type {'OPEN'|'RESOLVED'|'DECLINED'} */ (String(req.query.status))
      : undefined;
    const issues = listOrderIssues({ status, limit: Number(req.query.limit) || 200 }).map(
      issueAdmin,
    );
    // The queue is the one place that renders photos without an order around them, so it signs the
    // same way — `linkOrderIssuePhotos` takes anything shaped like { issues }.
    linkOrderIssuePhotos({ issues }, baseUrlOf(req));
    res.json({ issues, openCount: openIssueCount() });
  }),
);

/**
 * Answer a reported problem. RESOLVED means it was put right; DECLINED means it was looked at and
 * not upheld. Both are decisions — neither deletes what the customer sent.
 */
adminOrdersRouter.post(
  '/orders/:id/issues/:issueId',
  validateBody(
    z.object({
      status: z.enum(['RESOLVED', 'DECLINED']),
      resolution: z.string().trim().max(400).optional(),
      // Build List row 5: how it was put right, and why — required when it was put right.
      outcome: z.enum(['REFUND', 'REPLACEMENT', 'NONE']).optional(),
      refundReason: RefundReasonInput.optional(),
      amountPaise: z.number().int().min(0).max(500000).optional(),
      items: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(80),
            quantity: z.union([z.string().trim().max(20), z.number().min(0).max(1000)]).optional(),
          }),
        )
        .max(30)
        .optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    // Put right means money back, goods sent again, or neither (explained, nothing owed) — and for
    // the first two, which reason from the list. Checked before anything is written.
    let picked = null;
    if (req.body.status === 'RESOLVED') {
      if (!req.body.outcome)
        throw fail(
          422,
          'OUTCOME_REQUIRED',
          'Say how it was put right: a refund, a replacement, or neither.',
        );
      if (req.body.outcome !== 'NONE') picked = checkRefundReason(req.body.refundReason);
      if (req.body.outcome === 'REPLACEMENT' && !(req.body.items || []).length)
        throw fail(422, 'ITEMS_REQUIRED', 'Say which items are being replaced.');
    }
    // The same answer sent again (a double tap, a retry after a slow reply) is not a second
    // answer: it used to stamp a new time on the report and message the customer again on
    // WhatsApp, in the app and by push, and count a second refund in the weekly report.
    const current = getOrder(req.params.id);
    const stored = (current?.issues || []).find((i) => i.id === req.params.issueId);
    if (
      stored &&
      stored.status === req.body.status &&
      (stored.resolution || null) === (req.body.resolution || null)
    )
      return res.json({
        issue: stored,
        order: linkOrderIssuePhotos(orderAdmin(viewFor(req)(current)), baseUrlOf(req)),
        unchanged: true,
      });
    const issue = resolveOrderIssue(req.params.id, req.params.issueId, req.body);
    if (!issue) throw fail(404, 'NOT_FOUND', 'No such report on that order.');
    // The customer gets the operator's own words. Both outcomes are worth sending: a decline that
    // explains itself is the difference between an answer and silence.
    const resolved = getOrder(req.params.id);
    notifyComplaintResolved(resolved, issue, getCustomer(resolved?.customerId));
    if (issue.status === 'RESOLVED' && picked) {
      const replacement = req.body.outcome === 'REPLACEMENT';
      await recordRefundReason({
        order: resolved,
        kind: replacement ? 'REPLACEMENT' : 'COMPLAINT_REFUND',
        reason: picked.reason,
        note: picked.note,
        amountPaise: replacement ? null : (req.body.amountPaise ?? null),
        items: replacement ? req.body.items : [],
        issueId: issue.id,
        staff: req.staff,
        soft: true,
      }).catch((e) =>
        // eslint-disable-next-line no-console
        console.error('[refund-reason] complaint reason not saved:', e?.message || e),
      );
      track(
        'order_refunded',
        {
          order_id: req.params.id,
          reason: picked.reason,
          complaint_reason: issue.reason || null,
          amount: replacement ? null : (req.body.amountPaise ?? null),
          kind: replacement ? 'replacement' : 'complaint',
          to: replacement ? null : 'wallet',
        },
        { customerId: resolved?.customerId },
      );
    }
    // In-app + push: the customer sees the operator's reply in their notification centre too.
    if (resolved?.customerId && String(issue.resolution || '').trim()) {
      const cr = COPY.COMPLAINT_REPLY(resolved, String(issue.resolution).trim());
      emitNotification(resolved.customerId, {
        type: 'COMPLAINT_REPLY',
        title: cr.title,
        body: cr.body,
        data: { orderId: resolved.id, orderNumber: resolved.orderNumber, issueId: issue.id },
      });
    }
    res.json({
      issue,
      order: linkOrderIssuePhotos(orderDetail(req, getOrder(req.params.id)), baseUrlOf(req)),
    });
  }),
);

/** "Morning, 6:00 am – 12:00 pm" for the order's own window, or nothing if it cannot be resolved. */
function whenOf(order) {
  const c = listCommunities().find((x) => x.id === order?.address?.communityId);
  const w = c && communityWindows(c).find((x) => x.key === order.window);
  return w ? `${w.label}, ${w.hours}` : undefined;
}

/** Working days a bank refund is quoted as taking — the figure routes/customer-orders.js uses. */
const REFUND_DAYS = Number(process.env.REFUND_ETA_DAYS || 5);
/** Stages at which the bag already exists, so "cancelled before packing" would not be true. */
const AFTER_PACKING = new Set(['PACKING', 'OUT_FOR_DELIVERY']);

/**
 * What a cancellation gives back, by where it goes — the same sum the customer's own cancel
 * reports: wallet money returns to the wallet, every captured gateway payment to the bank. An
 * order whose payment had already failed got its wallet money back at that moment, so cancelling
 * it afterwards returns nothing more.
 */
function refundOf(order, was) {
  const walletPaise = was === 'PAYMENT_FAILED' ? 0 : Number(order.walletAppliedPaise || 0);
  const bankPaise = refundablePaymentsForOrder(order.id).reduce(
    (s, p) => s + Number(p.amountPaise || 0),
    0,
  );
  return { walletPaise, bankPaise, refundPaise: walletPaise + bankPaise };
}

/**
 * Tell the customer their order moved — every channel, from one place.
 *
 * Status changes land in four different routes (single, bulk, delivery hand-over, cancellation) and
 * each one used to call push directly. Adding a second channel to four call sites is how a channel
 * ends up firing on three of them, so they all come through here instead.
 * @param {any} order the order as it now stands
 * @param {{ was?: string, reason?: string }} [from] the status it had before this change, and the refund reason picked
 */
function notifyCustomer(order, { was, reason } = {}) {
  // WP-13: the tracker moved on a staff tap — recorded for every status the board moves.
  trackStage(order);
  if (!order?.customerId) return;
  const customer = getCustomer(order.customerId);
  const when = order.status === 'OUT_FOR_DELIVERY' ? whenOf(order) : undefined;
  // A cancellation by staff tells the customer what the customer's own cancel tells them
  // (routes/customer-orders.js): how much comes back and where it goes. It used to say only that
  // the order was cancelled "before packing" — with no figure, and untrue of a request approved
  // after the bag was packed (sweep 8 Dec 2026).
  const refund = order.status === 'CANCELLED' ? refundOf(order, was) : null;
  // In-app feed + push for each lifecycle status (order placed is handled at creation / payment).
  const builders = {
    PACKING: ['ORDER_PACKED', () => COPY.ORDER_PACKED(order)],
    OUT_FOR_DELIVERY: ['ORDER_OUT', () => COPY.ORDER_OUT(order)],
    // A first delivery also carries the second-order offer, when it applies (row 10).
    DELIVERED: [
      'ORDER_DELIVERED',
      () => deliveredCopyWithOffer(order, COPY.ORDER_DELIVERED(order)),
    ],
    CANCELLED: [
      'ORDER_CANCELLED',
      () =>
        COPY.ORDER_CANCELLED({
          ...order,
          refundPaise: refund.refundPaise,
          beforePacking: !AFTER_PACKING.has(was),
        }),
    ],
  };
  const entry = builders[order.status];
  if (entry) {
    const [type, make] = entry;
    const { title, body } = make();
    emitNotification(order.customerId, {
      type,
      title,
      body,
      data: {
        orderId: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        ...(refund ? { refundPaise: refund.refundPaise } : {}),
      },
    });
  }
  // WhatsApp per status — each dormant until its template env var is set.
  if (order.status === 'PACKING') waOrderPacked(order, customer);
  if (order.status === 'OUT_FOR_DELIVERY') notifyOrderOnTheWay(order, customer, when);
  if (refund) {
    waOrderCancelled(
      order,
      customer,
      refund.refundPaise > 0
        ? `A refund of ₹${Math.round(refund.refundPaise / 100)} has been initiated.`
        : 'No payment was taken.',
    );
    if (refund.refundPaise > 0) {
      const { bankPaise, walletPaise, refundPaise } = refund;
      const rf = COPY.REFUND_INITIATED(order, { bankPaise, walletPaise, days: REFUND_DAYS });
      emitNotification(order.customerId, {
        type: 'REFUND_INITIATED',
        title: rf.title,
        body: rf.body,
        data: {
          orderId: order.id,
          orderNumber: order.orderNumber,
          refundPaise,
          bankPaise,
          walletPaise,
        },
      });
      // As in the customer's own cancel: the WhatsApp refund message speaks of working days, so
      // it is only for the part going back to the bank.
      if (bankPaise > 0)
        waRefundInitiated(order, customer, `₹${Math.round(bankPaise / 100)}`, REFUND_DAYS);
    }
  }
  if (order.status === 'CANCELLED') {
    const paid =
      Number(order.walletAppliedPaise || 0) +
      (order.paymentMethod === 'PREPAID' ? Number(order.gatewayAmountPaise || 0) : 0);
    if (paid > 0)
      track(
        'order_refunded',
        // The reason the operator picked (Build List row 5); 'CANCELLED' only where none was asked.
        { order_id: order.id, reason: reason || 'CANCELLED', amount: paid, kind: 'cancel' },
        { customerId: order.customerId },
      );
  }
  // Right after a delivery, invite feedback / a rating.
  if (order.status === 'DELIVERED') {
    // In the feed, not a second push: the "Delivered" notification that fired a moment ago already
    // carries "Rate this order" and "Something wrong?" as buttons. Two buzzes for one event, one
    // second apart, is nagging — and the kind of repeated prompt the dark-pattern guidelines name.
    const fb = COPY.FEEDBACK_INVITE(order);
    emitNotification(order.customerId, {
      type: 'FEEDBACK_INVITE',
      title: fb.title,
      body: fb.body,
      data: { orderId: order.id, orderNumber: order.orderNumber, action: 'rate' },
      push: false,
    });
    waOrderDelivered(order, customer);
    waFeedbackInvite(order, customer);
    // A neighbour's invite pays out on the invited customer's first delivery (lib/growth.js).
    rewardReferral(order);
    trackDelivered(order);
  }
}

const StatusBody = z.object({
  status: z.enum(STATUSES),
  // Required when the status is CANCELLED (Build List row 5): why the money goes back.
  refundReason: RefundReasonInput.optional(),
});
adminOrdersRouter.patch(
  '/orders/:id/status',
  validateBody(StatusBody),
  asyncHandler(async (req, res) => {
    // CANCELLED refunds: admins only, checked before anything else (security pentest 21 Nov 2026).
    if (req.body.status === 'CANCELLED') assertMayCancelOrders(req);
    const o = getOrder(req.params.id);
    if (!o) throw fail(404, 'NOT_FOUND', 'Order not found');
    // Already there: answer with the order as it is — no new door code, no second notification.
    if (isRepeat(o, req.body.status))
      return res.json({
        order: linkOrderIssuePhotos(orderAdmin(viewFor(req)(o)), baseUrlOf(req)),
        unchanged: true,
      });
    // A cash order, or one with a code waiting to be read out, must go through /deliver so the
    // proof is actually taken. Without this the board could mark it delivered and the money would
    // never be recorded against it.
    if (req.body.status === 'DELIVERED') {
      const needsCash =
        o.paymentMethod === 'COD' && Number(o.codCollectedPaise || 0) < Number(o.totalPaise);
      if (needsCash || o.deliveryOtp)
        throw fail(
          409,
          'DELIVERY_PROOF_REQUIRED',
          needsCash
            ? 'Collect the cash and the customer’s code to complete this delivery.'
            : 'Enter the customer’s code to complete this delivery.',
        );
    }
    const allowed = NEXT[o.status] || [];
    if (o.status !== req.body.status && !allowed.includes(req.body.status)) {
      throw fail(409, 'INVALID_TRANSITION', `Cannot move ${o.status} → ${req.body.status}.`, {
        allowed,
      });
    }
    // Confirming an order nobody paid for gives away the goods and, if the capture lands later,
    // credits the customer the full amount as an orphan payment on top. See mayConfirmUnpaid.
    if (o.status === 'PENDING_PAYMENT' && req.body.status === 'CONFIRMED' && !mayConfirmUnpaid(o))
      throw fail(
        409,
        'NOT_PAID',
        'No payment has been captured for this order. Cancel it, or wait for the payment to land.',
      );
    // Asked before anything moves, so a cancel without a reason cancels nothing (Build List row 5).
    const picked =
      req.body.status === 'CANCELLED' ? checkRefundReason(req.body.refundReason) : null;
    const amountPaise = picked ? refundOf(o, o.status).refundPaise : null;
    const updated = transition(req.params.id, req.body.status);
    if (picked) keepRefundReason(req, updated, picked, { amountPaise });
    notifyCustomer(updated, { was: o.status, reason: picked?.reason });
    res.json({ order: linkOrderIssuePhotos(orderDetail(req, updated), baseUrlOf(req)) });
  }),
);

/**
 * Batch-advance many orders to the same status in one action — used by the fulfilment board to ship
 * a whole community together (all its orders move at once). Skips orders where the transition is
 * illegal. This is the single point a customer push-notification batch would fire from (the push
 * service is Adnan's; the status/tracking update is real here and the app reflects it on read).
 */
const AdvanceBody = z.object({
  orderIds: z.array(z.string()).min(1).max(500),
  status: z.enum(STATUSES),
  // Required for a bulk CANCELLED (Build List row 5): one reason for the whole batch.
  refundReason: RefundReasonInput.optional(),
});
adminOrdersRouter.post(
  '/orders/advance',
  validateBody(AdvanceBody),
  asyncHandler(async (req, res) => {
    const { orderIds, status } = req.body;
    // A bulk CANCELLED is a bulk refund: admins only (security pentest 21 Nov 2026).
    if (status === 'CANCELLED') assertMayCancelOrders(req);
    const picked = status === 'CANCELLED' ? checkRefundReason(req.body.refundReason) : null;
    const updated = [];
    const skipped = [];
    const view = viewFor(req);
    for (const id of orderIds) {
      const o = getOrder(id);
      if (!o) {
        // No order, so no number to name it by: null rather than a missing field, so every entry
        // has the same shape whatever the reason.
        skipped.push({ id, reason: 'NOT_FOUND', orderNumber: null });
        continue;
      }
      // Already in that state (moved by hand, or the group swept twice): leave it alone — see
      // isRepeat. Reported, not silently dropped, so the count still adds up.
      if (isRepeat(o, status)) {
        skipped.push({ id, reason: 'UNCHANGED', orderNumber: o.orderNumber });
        continue;
      }
      if (o.status !== status && !(NEXT[o.status] || []).includes(status)) {
        skipped.push({ id, reason: 'INVALID_TRANSITION', orderNumber: o.orderNumber });
        continue;
      }
      // Same rule in bulk. Sweeping a community to CONFIRMED must not quietly include the one
      // order in it that was never paid for.
      if (o.status === 'PENDING_PAYMENT' && status === 'CONFIRMED' && !mayConfirmUnpaid(o)) {
        skipped.push({ id, reason: 'NOT_PAID', orderNumber: o.orderNumber });
        continue;
      }
      // Delivery is settled one door at a time. An order still owing cash, or still waiting on the
      // customer's code, cannot be swept to DELIVERED with the rest of the van — the whole point of
      // the proof is that someone stood there and took it.
      if (
        status === 'DELIVERED' &&
        (o.deliveryOtp ||
          (o.paymentMethod === 'COD' && Number(o.codCollectedPaise || 0) < Number(o.totalPaise)))
      ) {
        skipped.push({ id, reason: 'DELIVERY_PROOF_REQUIRED', orderNumber: o.orderNumber });
        continue;
      }
      const amountPaise = picked ? refundOf(o, o.status).refundPaise : null;
      const row = transition(id, status);
      if (picked) keepRefundReason(req, row, picked, { amountPaise });
      notifyCustomer(row, { was: o.status, reason: picked?.reason });
      updated.push(orderAdmin(view(row)));
    }
    res.json({ updated, count: updated.length, skipped, notified: updated.length });
  }),
);

/**
 * Resolve a customer's cancellation request from the Fulfilment board.
 *   APPROVE  → order CANCELLED, wallet money refunded, coupon released.
 *   DECLINE  → request cleared, the order stays in its current stage.
 */
const CancelDecisionBody = z.object({
  decision: z.enum(['APPROVE', 'DECLINE']),
  // The customer asked, so "Cancelled by customer" unless the operator picks another reason.
  refundReason: RefundReasonInput.optional(),
});
adminOrdersRouter.post(
  '/orders/:id/cancel-decision',
  validateBody(CancelDecisionBody),
  asyncHandler(async (req, res) => {
    const o = getOrder(req.params.id);
    if (!o) throw fail(404, 'NOT_FOUND', 'Order not found');
    if (!o.cancelRequested) throw fail(409, 'NO_REQUEST', 'No cancellation request on this order.');
    // A request left over on an order that has since been delivered (or already cancelled) is
    // settled, not pending. Approving it would refund goods the customer is holding.
    if (o.status === 'DELIVERED')
      throw fail(
        409,
        'CANNOT_CANCEL',
        'This order has already been delivered, so the cancellation can no longer be approved.',
      );
    if (o.status === 'CANCELLED') throw fail(409, 'CANNOT_CANCEL', 'Already cancelled.');

    if (req.body.decision === 'APPROVE') {
      const picked = checkRefundReason(
        req.body.refundReason || {
          reason: 'CUSTOMER_CANCELLED',
          note: o.cancelReason || undefined,
        },
      );
      const amountPaise = refundOf(o, o.status).refundPaise;
      const { order: updated } = cancelOrder(req.params.id);
      keepRefundReason(req, updated, picked, { amountPaise });
      notifyCustomer(updated, { was: o.status, reason: picked.reason });
      return res.json({
        order: linkOrderIssuePhotos(orderAdmin(viewFor(req)(updated)), baseUrlOf(req)),
      });
    }

    const updated = patchOrder(req.params.id, (ord) => {
      ord.cancelRequested = false;
      ord.cancelReason = null;
      ord.timeline.push({ status: 'CANCEL_DECLINED', at: new Date().toISOString() });
    });
    res.json({ order: linkOrderIssuePhotos(orderAdmin(viewFor(req)(updated)), baseUrlOf(req)) });
  }),
);

// ── CSV builders ────────────────────────────────────────────────────────────
// csvEscape lives in lib/csv.js (formula-injection safe) and is shared with the procurement export.
function toCsv(rows, header) {
  return [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
}

/**
 * Dairy and meat lines are packed last and kept cold (build list row 36): the packing sheet says
 * so on the line. Read from the product's section today, so an order placed before a product
 * moved section still gets the right flag at the bench.
 */
const chilledLine = (it) => !!gateForCategory(getProduct(it.productId)?.category);

/** One row per line item — the packing bench view, grouped by order. */
function packingCsv(orders) {
  const header = [
    'Delivery date',
    'Order',
    'Customer',
    'Community',
    'Block',
    'Flat',
    'Window',
    'Product',
    'Qty',
    'Unit',
    'Keep cold',
    'Note',
  ];
  const windowOf = windowNamer();
  const rows = [];
  for (const o of orders) {
    for (const it of o.items) {
      rows.push([
        dayWords(o.deliveryDate),
        o.orderNumber,
        o.customerName,
        o.address?.communityName,
        o.address?.block,
        o.address?.flat,
        windowOf(o),
        it.name,
        it.quantity,
        unitLabel(it.unit, 'en'),
        chilledLine(it) ? 'CHILLED' : '',
        it.note || '',
      ]);
    }
  }
  return toCsv(rows, header);
}

/** One row per order — the driver manifest. */
function manifestCsv(orders) {
  const header = [
    'Delivery date',
    'Order',
    'Customer',
    'Mobile',
    'Community',
    'Block',
    'Flat',
    'Window',
    'Items',
    'Total',
    'Status',
  ];
  const windowOf = windowNamer();
  const rows = orders.map((o) => [
    dayWords(o.deliveryDate),
    o.orderNumber,
    o.customerName,
    o.mobile,
    o.address?.communityName,
    o.address?.block,
    o.address?.flat,
    windowOf(o),
    o.items.length,
    formatINR(o.totalPaise),
    inWords(o.status),
  ]);
  return toCsv(rows, header);
}

/**
 * POST /admin/orders/close-stale — cancel, in one action, orders still open after their delivery day.
 *
 * These accumulate because nothing retires a CONFIRMED or PACKING order the way expirePendingOrders
 * retires an abandoned checkout, and they were being summed into the procurement buy list. Closing
 * them is a REFUND on every order that was paid, which is why this is an operator action with an
 * explicit confirmation and not a nightly sweep: a cron job would have moved real money on 31 live
 * orders with nobody deciding.
 *
 * Three guards, in order:
 *  - the caller states how many orders they expect to close, and the request fails if the real
 *    number differs. The board could have changed between loading it and pressing the button, and a
 *    bulk refund is not something to discover you did.
 *  - only orders the SERVER agrees are stale are touched. An id the caller sends that is not stale
 *    is refused, not quietly skipped, because a caller who names the wrong order should hear so.
 *  - the audit row is written FIRST and awaited. If we cannot record who did this, we do not do it.
 */
const CloseStaleBody = z.object({
  /** How many the operator was shown. A mismatch means the board moved under them. */
  expectedCount: z.number().int().min(1).max(500),
  /** Optional: close only these. Omitted means every stale order. */
  orderIds: z.array(z.string()).max(500).optional(),
  reason: z.string().max(300).optional(),
  // Build List row 5: the reason from the list, required — this refunds every paid order in it.
  refundReason: RefundReasonInput.optional(),
});

adminOrdersRouter.post(
  '/orders/close-stale',
  validateBody(CloseStaleBody),
  asyncHandler(async (req, res) => {
    const today = todayISO();
    const all = listOrders().filter((o) => orderIsStale(o, today));
    const chosen = req.body.orderIds?.length
      ? all.filter((o) => req.body.orderIds.includes(o.id))
      : all;

    // An id that is not stale is a disagreement about the world, not a no-op. Say so.
    if (req.body.orderIds?.length) {
      const staleIds = new Set(all.map((o) => o.id));
      const bad = req.body.orderIds.filter((x) => !staleIds.has(x));
      if (bad.length)
        throw fail(409, 'NOT_STALE', `${bad.length} of those are not past their delivery day.`, {
          orderIds: bad.slice(0, 20),
        });
    }

    if (chosen.length !== req.body.expectedCount)
      throw fail(
        409,
        'COUNT_CHANGED',
        `This would close ${chosen.length} orders, not ${req.body.expectedCount}. Reload and check before confirming.`,
        { actual: chosen.length, expected: req.body.expectedCount },
      );

    // Why the money goes back, from the list (Build List row 5) — before anything moves.
    const picked = checkRefundReason(req.body.refundReason);

    // Written and awaited BEFORE anything moves. No record, no bulk refund.
    await recordAction({
      staff: req.staff,
      action: 'ORDERS_CLOSE_STALE',
      target: null,
      details: {
        count: chosen.length,
        reason: req.body.reason || null,
        refundReason: picked.reason,
        orders: chosen.map((o) => ({
          orderNumber: o.orderNumber,
          status: o.status,
          deliveryDate: o.deliveryDate,
          totalPaise: String(o.totalPaise),
        })),
      },
    });

    const closed = [];
    let refundedPaise = 0;
    for (const o of chosen) {
      const amountPaise = refundOf(o, o.status).refundPaise;
      const r = cancelOrder(o.id, { timelineStatus: 'CANCELLED' });
      if (!r?.changed) continue;
      keepRefundReason(req, r.order, picked, { kind: 'CLOSE_STALE', amountPaise });
      if (amountPaise > 0)
        track(
          'order_refunded',
          { order_id: o.id, reason: picked.reason, amount: amountPaise, kind: 'close_stale' },
          { customerId: o.customerId },
        );
      refundedPaise += Number(r.refundedPaise || 0);
      closed.push({
        orderNumber: r.order.orderNumber,
        refundedPaise: String(r.refundedPaise || 0),
      });
    }

    res.json({ closed: closed.length, refundedPaise: String(refundedPaise), orders: closed });
  }),
);

/** GET /admin/audit — the trail, newest first. Super admin only (see roleMayAccess). */
adminOrdersRouter.get(
  '/audit',
  asyncHandler(async (req, res) => {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    res.json({ actions: await listActions({ limit, target: req.query.target || undefined }) });
  }),
);

/**
 * Every download of the packing sheet or driver manifest is written to the audit trail (review
 * #33): it is a list of customers' names and flats leaving the system, and it used to leave no trace.
 */
function auditExport(req, type, rows) {
  // Returned so the route can wait for it. This used to be fired off and its failure only logged,
  // so the file still went out when the record of it could not be written — unlike every other
  // place that reveals customer details, which refuses (sweep 8 Dec 2026).
  return recordAction({
    staff: req.staff,
    action: 'ORDERS_EXPORTED',
    target: null,
    details: {
      type,
      rows,
      filters: { date: req.query.date || null, status: req.query.status || null },
    },
  });
}
