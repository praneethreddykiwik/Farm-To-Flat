/**
 * What the operators were told, kept so it can be read again and marked as dealt with.
 *   GET  /admin/alerts                      the list (open first), with a refund's live state
 *   POST /admin/alerts/:id/done             mark one as dealt with
 *   POST /admin/alerts/:id/retry-refund     try a failed refund again now
 *
 * Admins and the owner only (the default for any admin route not listed in the role rules): these
 * carry customer names, order numbers and money.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import { closeAlert, getAlert, listAlerts } from '../../lib/staff-notify.js';
import { refundState, retryRefundNow, REFUND_MAX_ATTEMPTS } from '../../lib/order-lifecycle.js';
import { recordAction } from '../../lib/audit.js';
import { getPayment, refundablePaymentsForOrder } from '../../customer-store.js';
import { rawOrders } from '../../store.js';
import { razorpayMode } from '../../lib/razorpay.js';

export const adminAlertsRouter = Router();

/**
 * Where the refund's amount comes from. The order's total and the amount owed back are often
 * different numbers — part was paid from the wallet (returned at once on cancelling), or items
 * were added later under a second payment — and "₹717 order, ₹485 refund" with no explanation
 * reads as a mistake. Everything here is read from the order and its payments; nothing is changed.
 */
function money(paymentId) {
  const pay = getPayment(paymentId);
  if (!pay) return {};
  const order = rawOrders().find((o) => o.id === pay.orderId) || null;
  const captured = order ? refundablePaymentsForOrder(order.id) : [];
  return {
    razorpayPaymentId: pay.razorpayPaymentId || null,
    paymentKind: pay.purpose === 'ORDER_ADDITION' ? 'ITEMS_ADDED_LATER' : 'ORDER',
    paidViaRazorpayPaise: String(pay.amountPaise ?? ''),
    alreadyRefundedPaise: String(pay.refundedPaise || 0),
    orderTotalPaise: order ? String(order.totalPaise ?? '') : null,
    paidFromWalletPaise: order ? String(order.walletAppliedPaise || 0) : null,
    // every card/UPI payment taken for this order, so the numbers can be added up by eye
    orderPayments: captured.map((p) => ({
      id: p.id,
      razorpayPaymentId: p.razorpayPaymentId || null,
      kind: p.purpose === 'ORDER_ADDITION' ? 'ITEMS_ADDED_LATER' : 'ORDER',
      amountPaise: String(p.amountPaise ?? ''),
      refundedPaise: String(p.refundedPaise || 0),
    })),
    customerName: order?.customerName || null,
    deliveryDate: order?.deliveryDate || null,
  };
}

/** An alert as the console shows it. A refund alert carries where the refund stands right now. */
function present(a) {
  const out = { ...a };
  if (a.type === 'REFUND_FAILED' && a.data?.paymentId) {
    const s = refundState(a.data.paymentId);
    if (s)
      out.refund = {
        paymentId: s.paymentId,
        orderNumber: s.orderNumber,
        amountPaise: String(s.amountPaise ?? ''),
        attempts: s.attempts,
        maxAttempts: REFUND_MAX_ATTEMPTS,
        reason: s.reason || null,
        advice: s.advice || null,
        firstFailedAt: s.firstFailedAt || null,
        lastTriedAt: s.lastTriedAt || null,
        nextRetryAt: s.nextRetryAt || null,
        stopped: !!s.gaveUpAt,
        resolved: s.resolved || null,
        // Could this server's keys open the payment at Razorpay? true / false / null (not known)
        gatewayCanRead: s.gateway?.canRead ?? null,
        gatewaySaid: s.gateway?.said || null,
        keyMode: razorpayMode(),
        ...money(a.data.paymentId),
      };
  }
  return out;
}

adminAlertsRouter.get(
  '/alerts',
  asyncHandler(async (req, res) => {
    const all = listAlerts();
    const open = all.filter((a) => a.status === 'OPEN');
    const done = all.filter((a) => a.status !== 'OPEN');
    const want = String(req.query.status || 'all').toLowerCase();
    const rows = want === 'open' ? open : want === 'done' ? done : [...open, ...done];
    res.json({
      alerts: rows.slice(0, 200).map(present),
      openCount: open.length,
      doneCount: done.length,
    });
  }),
);

adminAlertsRouter.post(
  '/alerts/:id/done',
  validateBody(z.object({ note: z.string().trim().max(300).optional() })),
  asyncHandler(async (req, res) => {
    const before = getAlert(req.params.id);
    if (!before) throw fail(404, 'NOT_FOUND', 'No such alert.');
    // Already marked done: who closed it, when, and their note stay as they were. A second tap
    // (or a second person) used to replace all three and add another row to the trail.
    if (before.status === 'DONE') return res.json({ alert: present(before), unchanged: true });
    const alert = closeAlert(req.params.id, {
      by: req.staff?.name || req.staff?.mobile || req.staff?.role || 'staff',
      note: req.body.note,
    });
    await recordAction({
      staff: req.staff,
      action: 'ALERT_MARKED_DONE',
      target: req.params.id,
      details: { type: before.type, title: before.title, note: req.body.note || null },
    }).catch((e) =>
      // eslint-disable-next-line no-console
      console.error('[alerts] audit of ALERT_MARKED_DONE not saved:', e?.message || e),
    );
    res.json({ alert: present(alert) });
  }),
);

adminAlertsRouter.post(
  '/alerts/:id/retry-refund',
  asyncHandler(async (req, res) => {
    const alert = getAlert(req.params.id);
    if (!alert) throw fail(404, 'NOT_FOUND', 'No such alert.');
    if (alert.type !== 'REFUND_FAILED' || !alert.data?.paymentId)
      throw fail(409, 'NOT_A_REFUND', 'This alert is not about a refund.');
    const result = await retryRefundNow(alert.data.paymentId);
    await recordAction({
      staff: req.staff,
      action: 'REFUND_RETRIED',
      target: alert.data.paymentId,
      details: {
        alertId: alert.id,
        ok: result.ok,
        refundedPaise: result.refundedPaise,
        code: result.code || null,
        reason: result.reason || null,
      },
    }).catch((e) =>
      // eslint-disable-next-line no-console
      console.error('[alerts] audit of REFUND_RETRIED not saved:', e?.message || e),
    );
    res.json({ result, alert: present(getAlert(req.params.id)) });
  }),
);
