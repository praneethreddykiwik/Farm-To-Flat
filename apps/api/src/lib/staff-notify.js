/**
 * Push notifications aimed at operators, not customers. Where lib/push.js rings a single customer's
 * devices for their own order, this fans a message out to every ADMIN / SUPER_ADMIN who has the app
 * installed — used for events an operator must act on, above all a procurement cost that broke the
 * buffer and is now waiting on an accept/reject.
 *
 * Same delivery caveat as lib/push.js: Expo relays to APNs/FCM, so a real phone only rings once those
 * are configured in the build. Until then this is a safe no-op and the in-app approvals list (which
 * polls) remains the source of truth. Fire-and-forget; never throws into the request path.
 */
import { listStaff } from '../access-store.js';
import { getCustomerIdByMobile, getDevices } from '../customer-store.js';
import { sendExpoPush } from './push.js';
import { formatINR } from './money.js';
import { getOps, listOps, putOpsSoft } from '../ops-store.js';

const ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);

/** Every push token belonging to a signed-in admin / super-admin, de-duplicated. */
export function adminPushTokens() {
  const tokens = new Set();
  for (const s of listStaff()) {
    if (!ADMIN_ROLES.has(s.role)) continue;
    const cid = getCustomerIdByMobile(s.mobile);
    if (!cid) continue;
    for (const t of getDevices(cid)) tokens.add(t);
  }
  return [...tokens];
}

/**
 * Keep what the operators were told, so it can be read again in the console's Alerts list and
 * marked as dealt with. Before this an alert was a push and nothing else: dismiss it, or have no
 * phone registered, and it was gone.
 *
 * `key` names the THING the alert is about ("refund:<payment id>"). A second alert with the same
 * key updates the one already open instead of adding another, so one stuck refund is one line.
 * Never throws: an alert that cannot be saved must not break the cancellation that raised it.
 *
 * @param {{ title: string, body?: string, data?: Record<string, any>, key?: string, done?: boolean }} a
 * @returns {object|null} the saved alert
 */
export function recordAlert({ title, body, data, key, done = false }) {
  try {
    const now = new Date().toISOString();
    const id = key
      ? `k_${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`
      : `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const prev = key ? getOps('staffAlert', id) : null;
    const alert = {
      id,
      key: key || null,
      type: String(data?.type || data?.kind || 'OTHER'),
      title: String(title || ''),
      body: String(body || ''),
      data: data || {},
      // `done`: good news about a problem already closed ("Refund went through") is added to its
      // history without putting it back on the to-do list.
      status: done ? 'DONE' : 'OPEN',
      ...(done && prev
        ? { doneAt: prev.doneAt, doneBy: prev.doneBy, doneNote: prev.doneNote }
        : {}),
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      // how many times the same problem was raised — "told 3 times" is itself information
      count: Number(prev?.count || 0) + 1,
      // every message about this problem, oldest first, so the list shows how it unfolded
      history: [
        ...(prev?.history || []),
        { at: now, title: String(title || ''), body: String(body || '') },
      ].slice(-20),
    };
    putOpsSoft('staffAlert', id, alert);
    return alert;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[alert] could not be saved:', e?.message || e);
    return null;
  }
}

/** Alerts, newest activity first. @param {{ status?: 'OPEN'|'DONE' }} [f] */
export function listAlerts({ status } = {}) {
  return listOps('staffAlert')
    .filter((a) => !status || a.status === status)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export const getAlert = (id) => getOps('staffAlert', id) || null;

/**
 * Mark an alert as dealt with. The alert is kept (it is the record that someone looked), only its
 * status changes.
 * @param {string} id
 * @param {{ by?: string, note?: string }} [opts]
 * @returns {object|null} the updated alert, or null when there is no such alert
 */
export function closeAlert(id, { by, note } = {}) {
  const a = getOps('staffAlert', id);
  if (!a) return null;
  // Closed once is closed: the first person's name, time and note are the record.
  if (a.status === 'DONE') return a;
  const next = {
    ...a,
    status: 'DONE',
    doneAt: new Date().toISOString(),
    doneBy: by || null,
    doneNote: note ? String(note).slice(0, 300) : null,
  };
  putOpsSoft('staffAlert', id, next);
  return next;
}

/**
 * Close the open alert about one thing, if there is one. Used when a problem fixes itself.
 * @param {string} key
 * @param {{ by?: string, note?: string }} [opts]
 */
export function closeAlertByKey(key, opts) {
  const id = `k_${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`;
  const a = getOps('staffAlert', id);
  return a && a.status === 'OPEN' ? closeAlert(id, opts) : null;
}

/**
 * Tell the operators: saved to the Alerts list, and pushed to every admin phone. `push: false`
 * saves without ringing — for an update to a problem they have already been told about.
 * Safe no-op for the push when no admin has the app installed; the saved alert is still there.
 * @param {{ title: string, body?: string, data?: Record<string, any>, key?: string, push?: boolean, done?: boolean }} a
 */
export function notifyAdmins({ title, body, data, key, push = true, done = false }) {
  const alert = recordAlert({ title, body, data, key, done });
  if (!push) return alert;
  const tokens = adminPushTokens();
  if (!tokens.length) return alert;
  sendExpoPush(tokens, { title, body, data: { ...(data || {}), alertId: alert?.id } });
  return alert;
}

/**
 * A procurement line's paid price broke the cost buffer and needs an admin decision. Push the exact
 * numbers the operator asked for: how far over the buffer it went, and the jump from the estimated
 * cost to the price actually paid. Only fires for a record the server marked NEEDS_APPROVAL.
 *
 * @param {object} record  the decided record from submitProcurementCost
 * @param {string} name    product name for the line
 */
export function notifyBufferExceeded(record, name) {
  if (!record || record.status !== 'NEEDS_APPROVAL') return;
  const v = record.variancePct;
  const buffer = Number(record.bufferPctAtSubmit || 0);
  const exceeded = v != null && Math.abs(v) > buffer;
  const dir = v == null ? 'off' : v >= 0 ? 'over' : 'under';
  const pct = v == null ? '?' : Math.abs(v).toFixed(1);
  const from = formatINR(record.estCostPaise);
  const to = formatINR(record.actualCostPaise);
  notifyAdmins({
    title: exceeded ? 'Cost over buffer — approval needed' : 'Cost needs your approval',
    // "this buffer value has been exceeded up to X% from cost A to cost B", plus what to do. When the
    // buy is inside the buffer (auto-approve is off) we say so instead of claiming it broke the buffer.
    body: exceeded
      ? `${name}: buffer exceeded ${pct}% ${dir} the ±${buffer}% limit — ${from} → ${to}. Accept or reject.`
      : `${name}: ${from} → ${to} (${pct}% ${dir}). Accept or reject.`,
    data: {
      kind: 'PROCUREMENT_BUFFER',
      productId: record.productId,
      dateKey: record.dateKey,
      variancePct: v,
      estCostPaise: record.estCostPaise,
      actualCostPaise: record.actualCostPaise,
      bufferPct: record.bufferPctAtSubmit,
    },
  });
}
