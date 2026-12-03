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

export const adminAlertsRouter = Router();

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
