/**
 * Customers — every customer's orders in the order they were placed: first, second, and on.
 *
 *   GET  /admin/customers                 everyone who has ordered, with where they stand
 *   GET  /admin/customers/:key            one customer's orders, numbered
 *   POST /admin/customers/:key/contact    their mobile number — asked for, with a reason, and recorded
 *
 * This is personal data about people who gave it to us to be fed, not to be studied, so the routes
 * are built to the Digital Personal Data Protection Act's duties rather than to convenience:
 *
 *   PURPOSE (s.4, s.5)   Serving and supporting the customer, and knowing how many come back. Not a
 *                        contact list: there is no export here and none should be added. Messaging
 *                        customers for marketing needs its own consent, which nobody has given.
 *   NO MORE THAN NEEDED  The list carries a masked number and a community — never the full number,
 *   (s.6, s.8)           never a flat. One customer's history carries what was ordered and what
 *                        became of it; the address and the phone stay on the order, for the people
 *                        delivering it.
 *   SAFEGUARDS (s.8(5))  Admin and Super admin only. Opening a person's history is written to the
 *                        audit trail; so is every number revealed, with the reason given. If the
 *                        trail cannot be written, the data is not shown.
 *   ERASURE (s.8(7),     An account that was deleted still has orders — the tax law requires the
 *   s.12)                record — but it has no name and no number here, and neither is recovered
 *                        from an old order's delivery details.
 *
 * Nothing is stored for any of this. The order book is read and counted on each request.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../../http.js';
import { validateBody } from '../../validate.js';
import { getOrder, listOrders } from '../../store.js';
import {
  flushWallet,
  getCustomer,
  getCustomerIdByMobile,
  getWallet,
  ledgerPush,
  listCustomerRecords,
  updateCustomer,
} from '../../customer-store.js';
import { findStaffByMobile } from '../../access-store.js';
import { summariseWallet } from '../../lib/wallet-audit.js';
import { getOps, listOps, removeOps } from '../../ops-store.js';
import {
  deletionConsentsOf,
  ordersBlockingDeletion,
  requestDeletion,
  scheduledDeletion,
} from '../../lib/account-deletion.js';
import { recordAction } from '../../lib/audit.js';
import { contactPrefsView } from '../../lib/contact-prefs.js';
import { currentSourceLabelOf } from '../../lib/current-source.js';
import {
  customerBook,
  historyLine,
  isErased,
  maskMobile,
  ordersByCustomer,
  summarise,
} from '../../lib/customer-history.js';

import {
  RefundReasonInput,
  checkRefundReason,
  recordRefundReason,
  refundReasonsForCustomer,
} from '../../lib/refund-reasons.js';
import { bagBalances } from '../../lib/bags.js';
import { track } from '../../lib/events.js';
import { isTestHousehold, withoutTest } from '../../lib/test-data.js';

export const adminCustomersRouter = Router();

/** Why a number may be asked for. A closed list: each is a reason to RING someone about an order. */
export const CONTACT_REASONS = {
  DELIVERY: 'A delivery or an order in hand',
  COMPLAINT: 'A complaint or a refund',
  PAYMENT: 'A payment query',
};

const digitsOf = (s) => String(s || '').replace(/\D/g, '');

adminCustomersRouter.get(
  '/customers',
  asyncHandler(async (req, res) => {
    // WP-7: test households (staff, app review, marked) are left out unless asked for with
    // ?test=show, when each row carries `test: true` so the operator can unmark it.
    const showTest = req.query.test === 'show';
    const allOrders = listOrders();
    const orders = showTest ? allOrders : withoutTest(allOrders);
    const book = customerBook(orders, getCustomer);
    if (showTest)
      book.customers = book.customers.map((c) => ({
        ...c,
        test: isTestHousehold(c.key, allOrders),
      }));
    const stage = String(req.query.stage || '').toUpperCase();
    const q = String(req.query.q || '')
      .trim()
      .toLowerCase();
    let customers = book.customers;
    if (['FIRST', 'SECOND', 'REGULAR'].includes(stage))
      customers = customers.filter((c) => c.stage === stage);
    // Date range, like a bank statement: customers who ordered between `from` and `to` (IST dates),
    // each with how many of their orders fell inside it. "Came back within N days" narrows further.
    const okDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
    const from = okDate(req.query.from) ? String(req.query.from) : null;
    const to = okDate(req.query.to) ? String(req.query.to) : null;
    if (from || to) {
      const byKey = ordersByCustomer(orders);
      const istDay = (iso) => new Date(Date.parse(iso) + 330 * 60e3).toISOString().slice(0, 10);
      customers = customers
        .map((c) => {
          const n = (byKey.get(c.key) || []).filter((o) => {
            const d = istDay(o.createdAt);
            return (!from || d >= from) && (!to || d <= to);
          }).length;
          return { ...c, ordersInRange: n };
        })
        .filter((c) => c.ordersInRange > 0);
    }
    const within = Number(req.query.secondWithin);
    if (within === 7 || within === 30)
      customers = customers.filter((c) => c.daysToSecond != null && c.daysToSecond <= within);
    if (q) {
      // A name, an order number, or a mobile number. The number is matched here, against the real
      // one, so an operator holding a customer on the phone can find them — but what comes back is
      // still the masked form. Fewer than four digits would be a way to page through everyone.
      const digits = digitsOf(q);
      const byKey = ordersByCustomer(orders);
      customers = customers.filter((c) => {
        if (c.name && c.name.toLowerCase().includes(q)) return true;
        const list = byKey.get(c.key) || [];
        if (list.some((o) => String(o.orderNumber).toLowerCase().includes(q))) return true;
        if (c.erased || digits.length < 4) return false;
        const account = list[0].customerId ? getCustomer(list[0].customerId) : null;
        const mobile = digitsOf(account?.mobile || list[list.length - 1].mobile);
        return digits.length === 10 ? mobile.endsWith(digits) : mobile.includes(digits);
      });
    }
    res.json({ totals: book.totals, customers, reasons: CONTACT_REASONS, range: { from, to } });
  }),
);

/**
 * What the customer chose at sign-up (Build List rows 2 and 25): notifications, WhatsApp, and where
 * they bought vegetables before. Only for a real account — guest keys have none. No personal data.
 */
const signupAnswers = (customerId) => {
  const c = customerId ? getCustomer(customerId) : null;
  if (!c || isErased(c)) return null;
  return { ...contactPrefsView(c.id), currentSource: currentSourceLabelOf(c.id) };
};

/** The customer behind a key, or a 404 — never a hint about whether a key was merely malformed. */
function find(key) {
  const list = ordersByCustomer(listOrders()).get(key);
  if (!list) throw fail(404, 'NOT_FOUND', 'No customer with orders matches that.');
  return list;
}

adminCustomersRouter.get(
  '/customers/:key',
  asyncHandler(async (req, res) => {
    const list = find(req.params.key);
    // Recorded BEFORE anything is returned, and awaited: recordAction throws when the trail cannot
    // be written, and a history nobody can be shown to have opened is not one we hand over.
    await recordAction({
      staff: req.staff,
      action: 'CUSTOMER_HISTORY_VIEWED',
      target: req.params.key,
      details: { orders: list.length },
    });
    res.json({
      customer: summarise(req.params.key, list, getCustomer),
      // Newest first to read; each keeps the number it had in the order they were placed.
      orders: list.map((o, i) => historyLine(o, i + 1)).reverse(),
      signupAnswers: signupAnswers(list[0].customerId),
      // Build List rows 4 + 5: every refund or replacement with its reason, and the bags they hold.
      refundReasons: refundReasonsForCustomer(list[0]?.customerId || null),
      bagsHeld: bagBalances().get(req.params.key)?.held ?? 0,
    });
  }),
);

const ContactBody = z.object({
  reason: z.enum(/** @type {[string, ...string[]]} */ (Object.keys(CONTACT_REASONS))),
});

adminCustomersRouter.post(
  '/customers/:key/contact',
  validateBody(ContactBody),
  asyncHandler(async (req, res) => {
    const list = find(req.params.key);
    const last = list[list.length - 1];
    const account = last.customerId ? getCustomer(last.customerId) : null;
    if (last.customerId && (!account || isErased(account)))
      throw fail(
        410,
        'ERASED',
        'This customer deleted their account. There is no number on record for them.',
      );
    const mobile = account?.mobile || last.mobile;
    if (!mobile) throw fail(404, 'NOT_FOUND', 'No number on record for this customer.');
    await recordAction({
      staff: req.staff,
      action: 'CUSTOMER_CONTACT_REVEALED',
      target: req.params.key,
      // The reason, never the number: the trail must not become a second place the number lives.
      details: { reason: req.body.reason },
    });
    res.json({
      mobile,
      name: account?.name || (last.customerId ? null : last.customerName) || null,
    });
  }),
);

// ── managing an account: profile, wallet, deletion (20 Nov 2026) ───────────────
// Keyed like the rest of this section: the key is the customer id (guest keys have no account to
// manage). An account with no orders yet is found by its exact mobile number, which is logged.

function accountOr404(key) {
  const c = getCustomer(key);
  if (!c)
    throw fail(
      404,
      'NOT_FOUND',
      'No account with that id. Guest orders have no account to manage.',
    );
  if (isErased(c)) throw fail(410, 'ERASED', 'This account has been deleted.');
  return c;
}

const accountView = (c) => {
  const w = getWallet(c.id);
  const del = scheduledDeletion(c.id);
  return {
    key: c.id,
    name: c.name || null,
    mobileMasked: maskMobile(c.mobile),
    createdAt: c.createdAt || null,
    walletBalancePaise: String(w.balancePaise),
    deletion: del || null,
    // Every time this account asked to be deleted, and what it agreed to (the tick-box).
    deletionRequests: deletionConsentsOf(c.id).map(({ at, via, reason, consent }) => ({
      at,
      via,
      reason,
      consent,
    })),
    signupAnswers: signupAnswers(c.id),
    // Build List row 5: refunds and replacements with the reason picked, newest first.
    refundReasons: refundReasonsForCustomer(c.id),
  };
};

adminCustomersRouter.get(
  '/customer-lookup',
  asyncHandler(async (req, res) => {
    const mobile = String(req.query.mobile || '')
      .replace(/\D/g, '')
      .slice(-10);
    if (!/^[6-9]\d{9}$/.test(mobile))
      throw fail(422, 'VALIDATION', 'Enter a 10-digit mobile number.');
    const cid = getCustomerIdByMobile(mobile);
    await recordAction({
      staff: req.staff,
      action: 'CUSTOMER_LOOKUP',
      target: maskMobile(mobile),
      details: { found: !!cid },
    });
    if (!cid) throw fail(404, 'NOT_FOUND', 'No account uses that number.');
    res.json({ account: accountView(accountOr404(cid)) });
  }),
);

adminCustomersRouter.get(
  '/customers/:key/account',
  asyncHandler(async (req, res) => {
    const c = accountOr404(req.params.key);
    res.json({ account: accountView(c), ledger: getWallet(c.id).ledger.slice(0, 100) });
  }),
);

adminCustomersRouter.patch(
  '/customers/:key/account',
  validateBody(z.object({ name: z.string().trim().min(1).max(80) })),
  asyncHandler(async (req, res) => {
    const c = accountOr404(req.params.key);
    // The name it already has: nothing to save, and no "name changed" in the trail for a name
    // that did not change.
    if ((c.name || '') === req.body.name)
      return res.json({ account: accountView(c), unchanged: true });
    updateCustomer(c.id, { name: req.body.name });
    await recordAction({ staff: req.staff, action: 'CUSTOMER_NAME_CHANGED', target: c.id });
    res.json({ account: accountView(getCustomer(c.id)) });
  }),
);

/**
 * Every wallet that holds money, and where that money came from (owner only, read-only). Built so
 * test balances can be found and cleared before launch without touching a balance a customer paid
 * for. Mobile numbers are masked, as everywhere else in the console.
 */
adminCustomersRouter.get(
  '/wallet-audit',
  asyncHandler(async (_req, res) => {
    const wallets = [];
    for (const c of listCustomerRecords()) {
      const w = getWallet(c.id);
      if (!(w.balancePaise > 0)) continue;
      const sum = summariseWallet(w.ledger);
      wallets.push({
        key: c.id,
        name: c.name || null,
        mobileMasked: isErased(c) ? null : maskMobile(c.mobile),
        erased: isErased(c),
        staffRole: findStaffByMobile(c.mobile)?.role || null,
        createdAt: c.createdAt || null,
        balancePaise: String(w.balancePaise),
        ...Object.fromEntries(
          Object.entries(sum).map(([k, v]) => [k, typeof v === 'number' ? String(v) : v]),
        ),
      });
    }
    wallets.sort((a, b) => Number(b.balancePaise) - Number(a.balancePaise));
    const total = (pick) =>
      String(wallets.filter(pick).reduce((s, w) => s + Number(w.balancePaise), 0));
    res.json({
      wallets,
      totals: {
        count: wallets.length,
        balancePaise: total(() => true),
        noCashPaise: total((w) => w.backing === 'NO_CASH'),
        mixedPaise: total((w) => w.backing === 'MIXED'),
        cashPaise: total((w) => w.backing === 'CASH'),
      },
    });
  }),
);

// Goodwill credit or a correction, with a reason the customer can read in their wallet history.
const WalletBody = z.object({
  direction: z.enum(['CREDIT', 'DEBIT']),
  amountPaise: z.number().int().min(100).max(500000),
  reason: z.string().trim().min(3).max(140),
  // Build List row 5: a credit that IS a refund says so, with a reason from the list and (when it
  // is about one) the order. Without this it is goodwill or a correction, as before.
  refund: RefundReasonInput.extend({ orderId: z.string().trim().min(1).max(80).optional() })
    .optional()
    .nullable(),
});

adminCustomersRouter.post(
  '/customers/:key/wallet',
  validateBody(WalletBody),
  asyncHandler(async (req, res) => {
    const c = accountOr404(req.params.key);
    const { direction, amountPaise, reason } = req.body;
    if (direction === 'DEBIT' && amountPaise > getWallet(c.id).balancePaise)
      throw fail(422, 'INSUFFICIENT', 'That is more than the wallet holds.');
    // Checked before any money moves: the reason must be on the list, the order must be theirs.
    let refund = null;
    if (req.body.refund) {
      if (direction !== 'CREDIT')
        throw fail(422, 'VALIDATION', 'Only a credit can be marked as a refund.');
      const picked = checkRefundReason(req.body.refund);
      const order = req.body.refund.orderId ? getOrder(req.body.refund.orderId) : null;
      if (req.body.refund.orderId && (!order || order.customerId !== c.id))
        throw fail(422, 'ORDER_NOT_THEIRS', 'That order is not one of this customer’s.');
      refund = { ...picked, order };
    }
    const entry = ledgerPush(
      c.id,
      direction,
      amountPaise,
      'ADJUSTMENT',
      `adj_${Date.now().toString(36)}`,
      reason,
      {
        actor: req.staff?.email || req.staff?.name || 'admin',
      },
    );
    await flushWallet(c.id);
    await recordAction({
      staff: req.staff,
      action: direction === 'CREDIT' ? 'WALLET_CREDITED' : 'WALLET_DEBITED',
      target: c.id,
      details: {
        amountPaise,
        reason,
        entry: entry.id,
        ...(refund
          ? { refundReason: refund.reason, orderNumber: refund.order?.orderNumber || null }
          : {}),
      },
    });
    if (refund) {
      await recordRefundReason({
        order: refund.order,
        customerId: c.id,
        kind: 'WALLET_CREDIT',
        reason: refund.reason,
        note: refund.note,
        amountPaise,
        staff: req.staff,
        soft: true,
      });
      if (refund.order)
        track(
          'order_refunded',
          {
            order_id: refund.order.id,
            reason: refund.reason,
            amount: amountPaise,
            kind: 'wallet_credit',
            to: 'wallet',
          },
          { customerId: c.id },
        );
    }
    res.status(201).json({ account: accountView(getCustomer(c.id)) });
  }),
);

// Delete on the customer's request (phone, email): same 60-day grace and the same blocks as in the
// app. Cancelling restores the account at once.
adminCustomersRouter.post(
  '/customers/:key/deletion',
  validateBody(z.object({ reason: z.string().trim().min(3).max(140) })),
  asyncHandler(async (req, res) => {
    const c = accountOr404(req.params.key);
    const blocking = ordersBlockingDeletion(c.id);
    if (blocking.length)
      throw fail(
        409,
        'ORDERS_IN_PROGRESS',
        `${blocking.length} order(s) are still in progress. Finish or cancel them first.`,
      );
    // Already scheduled: the first request stands, untouched. Asking again used to start the
    // 60 days over, write a second consent record and a second audit row, and sign the customer
    // out again (sweep 8 Dec 2026).
    const scheduled = getOps('deletion', c.id);
    if (scheduled)
      return res.json({
        scheduled: true,
        deleteAfter: scheduled.deleteAfter,
        walletBalancePaise: getWallet(c.id).balancePaise,
        unchanged: true,
      });
    const r = await requestDeletion(c.id, {
      walletBalancePaise: getWallet(c.id).balancePaise,
      via: 'ADMIN_ON_REQUEST',
      reason: `${req.body.reason} (by ${req.staff?.email || 'admin'})`,
    });
    await recordAction({
      staff: req.staff,
      action: 'CUSTOMER_DELETION_SCHEDULED',
      target: c.id,
      details: { reason: req.body.reason },
    });
    res.json(r);
  }),
);

adminCustomersRouter.delete(
  '/customers/:key/deletion',
  asyncHandler(async (req, res) => {
    const c = accountOr404(req.params.key);
    if (!getOps('deletion', c.id))
      throw fail(404, 'NOT_FOUND', 'No deletion is scheduled for this account.');
    await removeOps('deletion', c.id);
    await recordAction({ staff: req.staff, action: 'CUSTOMER_DELETION_CANCELLED', target: c.id });
    res.json({ account: accountView(getCustomer(c.id)) });
  }),
);

// Every scheduled deletion, soonest first.
adminCustomersRouter.get(
  '/deletions',
  asyncHandler(async (_req, res) => {
    const rows = listOps('deletion')
      .map((d) => {
        const c = getCustomer(d.id);
        return {
          key: d.id,
          name: c?.name || null,
          mobileMasked: c ? maskMobile(c.mobile) : null,
          requestedAt: d.requestedAt,
          deleteAfter: d.deleteAfter,
          via: d.via || null,
          consent: d.consent || null,
        };
      })
      .sort((a, b) => (a.deleteAfter < b.deleteAfter ? -1 : 1));
    res.json({ deletions: rows });
  }),
);
