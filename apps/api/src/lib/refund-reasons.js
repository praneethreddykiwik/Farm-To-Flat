/**
 * Why money went back — Rapture7 App Build List row 5 ("if I click refund, ask the reason").
 *
 * Every place an operator returns money (cancel with refund, close stale orders, a wallet credit
 * marked as a refund, a complaint put right by a refund) or sends a replacement asks for one reason
 * from a short list. The answer is stored against the order (OpsRecord kind `refundReason`), shown
 * in the order and customer drawers, carried on the `order_refunded` event and counted in the
 * Friday report's "Refunds by reason" table.
 *
 * The list itself is a settings document (`refundReasons`), editable in the admin. Its keys are
 * what the reports group by, so a key that has been used can be switched off but never deleted.
 *
 * Privacy: a record carries the order, the customer's account id, the reason key and an operator's
 * short note — the note is masked for the View only role by its key name (`note`), and never goes
 * into a tracking event.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { fail } from '../http.js';
import { getSettings, listOps, putOps, putOpsSoft } from '../ops-store.js';

/** What kind of giving-back a record is. */
export const REFUND_KINDS = /** @type {const} */ ([
  'CANCEL', // an operator cancelled the order (single, bulk, or a customer's request approved)
  'CUSTOMER_CANCEL', // the customer cancelled it themselves in the app, before packing
  'CLOSE_STALE', // "close orders past their delivery day"
  'WALLET_CREDIT', // a wallet credit the operator marked as a refund
  'COMPLAINT_REFUND', // a complaint put right with money
  'REPLACEMENT', // a complaint put right with goods — no money, the items are recorded
]);

/** Reason keys: capitals, digits and _, like every other key the reports group by. */
export const REASON_KEY = /^[A-Z][A-Z0-9_]{1,23}$/;

/** The reason an operator picked, as a request carries it. Checked against the live list later. */
export const RefundReasonInput = z.object({
  reason: z.string().trim().regex(REASON_KEY, 'Pick a reason from the list.'),
  note: z.string().trim().max(200).optional(),
});

/** The reasons list as it stands (defaults merged with what the admin saved). */
export function refundReasonOptions() {
  const opts = getSettings('refundReasons').options;
  return Array.isArray(opts) ? opts : [];
}

/** The words for a key, for screens and sheets. An unknown key reads as itself, never "undefined". */
export function reasonLabel(key) {
  if (!key) return '';
  const o = refundReasonOptions().find((x) => x.key === key);
  return o?.label || String(key).replace(/_/g, ' ').toLowerCase();
}

/**
 * Check what the operator picked. Returns `{ reason, note }`, or throws a 422 that says what is
 * missing. `required: false` lets an absent reason through as null (the caller decides the default).
 * @param {{ reason?: string, note?: string } | null | undefined} input
 * @param {{ required?: boolean }} [opts]
 */
export function checkRefundReason(input, { required = true } = {}) {
  if (!input || !input.reason) {
    if (!required) return null;
    throw fail(422, 'REFUND_REASON_REQUIRED', 'Pick a reason for the refund first.');
  }
  const opt = refundReasonOptions().find((o) => o.key === input.reason);
  if (!opt || opt.enabled === false)
    throw fail(422, 'REFUND_REASON_INVALID', 'That reason is not on the list. Pick another.');
  const note = String(input.note || '').trim();
  if (opt.noteRequired && note.length < 3)
    throw fail(422, 'REFUND_NOTE_REQUIRED', `Add a short note for “${opt.label}”.`);
  return { reason: opt.key, note: note || null };
}

const newId = (orderId) =>
  `rr_${String(orderId || 'none').slice(0, 40)}_${Date.now().toString(36)}${randomBytes(3).toString('hex')}`;

/**
 * Store one reason against an order.
 *
 * Durable (awaited, throws) from the console, where the operator is about to be told "done"; soft
 * from the customer's own cancel, where a reporting record must never stop the cancellation.
 * @param {{
 *   order?: any, customerId?: string|null, kind: typeof REFUND_KINDS[number],
 *   reason: string, note?: string|null, amountPaise?: number|null,
 *   items?: Array<{ name: string, quantity?: string|number }>, issueId?: string|null,
 *   staff?: any, soft?: boolean,
 * }} r
 */
export async function recordRefundReason(r) {
  const o = r.order || null;
  const rec = {
    orderId: o?.id || null,
    orderNumber: o?.orderNumber || null,
    customerId: o?.customerId || r.customerId || null,
    communityName: o?.address?.communityName || null,
    kind: r.kind,
    reason: r.reason,
    note: r.note || null,
    amountPaise: r.amountPaise == null ? null : Math.max(0, Math.round(Number(r.amountPaise) || 0)),
    items: Array.isArray(r.items)
      ? r.items.slice(0, 30).map((i) => ({
          name: String(i.name || '').slice(0, 80),
          quantity: i.quantity == null ? null : String(i.quantity).slice(0, 20),
        }))
      : [],
    issueId: r.issueId || null,
    byRole: r.staff?.role || (r.kind === 'CUSTOMER_CANCEL' ? 'CUSTOMER' : null),
    // An operator's display name, masked for the View only role (NAME_KEYS has staffname).
    staffName: r.staff?.name || r.staff?.email || null,
    at: new Date().toISOString(),
  };
  const id = newId(rec.orderId);
  return r.soft ? putOpsSoft('refundReason', id, rec) : putOps('refundReason', id, rec);
}

/** A record as the console shows it: the stored fields plus the reason's words. */
export const refundReasonView = (r) => ({
  id: r.id,
  orderId: r.orderId,
  orderNumber: r.orderNumber,
  kind: r.kind,
  reason: r.reason,
  reasonLabel: reasonLabel(r.reason),
  note: r.note || null,
  amountPaise: r.amountPaise == null ? null : String(r.amountPaise),
  items: r.items || [],
  issueId: r.issueId || null,
  byRole: r.byRole || null,
  staffName: r.staffName || null,
  at: r.at,
});

const newestFirst = (a, b) => (a.at < b.at ? 1 : -1);

/** Every reason recorded on one order, newest first. */
export function refundReasonsForOrder(orderId) {
  if (!orderId) return [];
  return listOps('refundReason')
    .filter((r) => r.orderId === orderId)
    .sort(newestFirst)
    .map(refundReasonView);
}

/** Every reason recorded for one customer (all their orders and wallet credits), newest first. */
export function refundReasonsForCustomer(customerId) {
  if (!customerId) return [];
  return listOps('refundReason')
    .filter((r) => r.customerId === customerId)
    .sort(newestFirst)
    .map(refundReasonView);
}

/** Keys that have been used at least once — these may be switched off but not deleted. */
export function usedReasonKeys() {
  return new Set(listOps('refundReason').map((r) => r.reason));
}

/**
 * "Refunds by reason" for a time range (ISO instants as ms): count, money and replacements per
 * reason, most frequent first. One row per reason key, with its words.
 */
export function refundsByReason({ fromMs = 0, toMs = Date.now() + 864e5 } = {}) {
  const rows = listOps('refundReason').filter((r) => {
    const t = Date.parse(r.at);
    return t >= fromMs && t <= toMs;
  });
  const m = new Map();
  for (const r of rows) {
    const e = m.get(r.reason) || {
      reason: r.reason,
      label: reasonLabel(r.reason),
      count: 0,
      refunds: 0,
      replacements: 0,
      amountPaise: 0,
      orders: new Set(),
    };
    e.count += 1;
    if (r.kind === 'REPLACEMENT') e.replacements += 1;
    else e.refunds += 1;
    e.amountPaise += Number(r.amountPaise || 0);
    if (r.orderId) e.orders.add(r.orderId);
    m.set(r.reason, e);
  }
  const byReason = [...m.values()]
    .map(({ orders, ...e }) => ({ ...e, orders: orders.size }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return {
    total: rows.length,
    amountPaise: rows.reduce((n, r) => n + Number(r.amountPaise || 0), 0),
    byReason,
  };
}
