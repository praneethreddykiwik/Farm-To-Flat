/**
 * The one place a customer notification is created and delivered.
 *
 * `emitNotification` writes the event to the customer's in-app feed (the notification centre, which
 * they can always open and read back) AND sends an Expo push to their devices. WhatsApp for order
 * and complaint events continues to go through notify-whatsapp.js at the same call sites; this module
 * owns the in-app record + push so every event is tracked in one shape.
 *
 * It is deliberately decoupled from store.js / customer-store.js write paths and is only ever called
 * from ROUTE handlers, to avoid an import cycle (customer-store → lib/*; routes → everything).
 */
import { addNotification, getDevices } from '../customer-store.js';
import { shortSentences } from './tracker.js';
import { sendExpoPush } from './push.js';
import { getCommunity } from '../store.js';
import { cutoffMsFor } from './windows.js';

/** "9 PM" — the order's own cut-off as a clock reads it, or null. */
export function cutoffClockOf(o) {
  try {
    const ms = cutoffMsFor(getCommunity(o?.address?.communityId), o?.deliveryDate, o?.window);
    if (ms == null) return null;
    return new Date(ms)
      .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
      .replace(':00', '')
      .replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toUpperCase()}`);
  } catch {
    return null;
  }
}

/**
 * The four moments of an order that arrives. Their pushes share one replace-key, so the customer's
 * phone shows a single card that advances rather than four that pile up, and each carries a row of
 * dots so the stage reads at a glance even collapsed: "●●●○ Out for delivery".
 */
const ORDER_STEP = { ORDER_PLACED: 1, ORDER_PACKED: 2, ORDER_OUT: 3, ORDER_DELIVERED: 4 };
const ORDER_STEPS = 4;
export const progressDots = (step, total = ORDER_STEPS) =>
  '●'.repeat(Math.max(0, Math.min(total, step))) + '○'.repeat(Math.max(0, total - step));

/**
 * How an event's push should behave on the phone (replace in place, action buttons).
 * @returns {{ replaceKey?: string, dots?: string, categoryId?: string }}
 */
export function pushShape(type, data = {}) {
  // "Tomorrow's basket is ready" (row 9) carries Confirm · Edit · Skip. Every button only brings the
  // app forward (customer src/lib/notificationRoutes.js): nothing is ordered from the shade.
  if (type === 'TOMORROW_BASKET') return { categoryId: 'tomorrowbasket' };
  const step = ORDER_STEP[type];
  if (!step || !data.orderId) return {};
  return {
    replaceKey: `order-${data.orderId}`,
    dots: progressDots(step),
    // Delivered carries the buttons — "Rate this order" · "Something wrong?" — so the follow-up
    // does not need a second notification a second later.
    ...(type === 'ORDER_DELIVERED' ? { categoryId: 'orderdelivered' } : {}),
  };
}

/**
 * Record an event in the feed and push it. `data` travels to the app so it can deep-link.
 * `push: false` records it in the feed only — for something worth keeping but not worth a buzz.
 * @param {string} customerId
 * @param {{ type?: string, title?: string, body?: string, data?: Record<string, any>, push?: boolean }} [event]
 */
export function emitNotification(customerId, { type, title, body, data = {}, push = true } = {}) {
  if (!customerId || !title) return null;
  const record = addNotification(customerId, { type, title, body, data });
  const tokens = getDevices(customerId);
  if (push && tokens?.length) {
    const shape = pushShape(type, data);
    sendExpoPush(tokens, {
      title,
      body: shape.dots ? `${shape.dots}  ${body}` : body,
      data: { ...data, type, notificationId: record?.id },
      replaceKey: shape.replaceKey,
      categoryId: shape.categoryId,
    });
  }
  return record;
}

/* ── copy helpers ──────────────────────────────────────────────────────────── */

export function firstName(customer) {
  const n = String(customer?.name || '').trim();
  return n ? n.split(/\s+/)[0] : 'there';
}

const rupees = (paise) => `₹${Math.round(Number(paise || 0) / 100).toLocaleString('en-IN')}`;

/** A short, human list of what's in the order — "Tomato · 1 kg, Palak · 2, +3 more". */
export function itemsSummary(order, max = 5) {
  const items = Array.isArray(order?.items) ? order.items : [];
  if (!items.length) return '';
  const fmt = (l) => {
    const q = Number(l.quantity);
    const qty = Number.isFinite(q)
      ? q % 1 === 0
        ? String(q)
        : q.toFixed(2).replace(/0$/, '')
      : '';
    // Units are stored in capitals (KG, BUNCH, PIECE…). Compared as written, "piece" never
    // matched and the push read "Tomato · 1 KG, Coconut · 2 PIECE" (sweep 8 Dec 2026).
    const u = String(l.unit || '').toLowerCase();
    const unit = u && u !== 'piece' && u !== 'pc' ? ` ${u}` : '';
    return `${l.name}${qty ? ` · ${qty}${unit}` : ''}`;
  };
  const shown = items.slice(0, max).map(fmt).join(', ');
  const extra = items.length > max ? `, +${items.length - max} more` : '';
  return shown + extra;
}

/**
 * In-app + push copy for each lifecycle event, keyed by a notification type. Returns { title, body }.
 * The caller supplies the order / extras. Kept here so every surface reads the same wording.
 */
export const COPY = {
  ORDER_PLACED: (o) => ({
    title: 'Order placed 🌱',
    // WP-2 / row 24: say when it can still be changed — the order's own cut-off.
    body: cutoffClockOf(o)
      ? `${o.orderNumber} is confirmed. You can change it until ${cutoffClockOf(o)}.`
      : `${o.orderNumber} is confirmed. Tap to track your order.`,
  }),
  ORDER_PACKED: (o) => ({
    title: 'Packed & ready 📦',
    body: `${o.orderNumber} has been packed this morning and is ready for delivery.`,
  }),
  // Row 24: no clock times in alerts (positioning rules) — the window's hours are not repeated here.
  ORDER_OUT: (o) => {
    const items = itemsSummary(o);
    const code = o.deliveryOtp ? ` Your door code is ${o.deliveryOtp}.` : '';
    return {
      title: 'Out for delivery 🛵',
      body: `Harvested overnight, packed this morning: ${o.orderNumber} is on its way${items ? ` with ${items}.` : '.'}${code}${shortSentences(
        o,
      )
        .map((s) => ` ${s}`)
        .join('')}`,
    };
  },
  ORDER_DELIVERED: (o) => ({
    title: 'Delivered ✅',
    body: (o.timeline || []).some((t) => t?.status === 'DELIVERED' && t.leftAtDoor)
      ? `${o.orderNumber} was left at your door — there's a photo in the app. Anything wrong? Report it from your order screen within the complaint window.`
      : `${o.orderNumber} has been delivered. Please check the bag — anything wrong? Report it from your order screen. Want the same tomorrow? Order again before the cut-off.`,
  }),
  ORDER_CANCELLED: (o) => ({
    title: 'Order cancelled',
    // "before packing" is said only when it is so: a request approved after the bag was packed
    // passes beforePacking: false (routes/admin/orders.js).
    body: `${o.orderNumber} was cancelled${o.beforePacking === false ? '' : ' before packing'}.${
      o.refundPaise ? ` ${rupees(o.refundPaise)} will be refunded.` : ''
    }`,
  }),
  CANCEL_REQUESTED: (o) => ({
    title: 'Cancellation requested',
    body: `We've received your request to cancel ${o.orderNumber}. As it was already packed, our team will confirm shortly.`,
  }),
  // Refund copy says WHERE the money goes: gateway (UPI/card) money returns to the bank account
  // and takes a few working days; wallet money is credited back to the Fooducia wallet instantly.
  REFUND_INITIATED: (o, { bankPaise = 0, walletPaise = 0, days = 5 } = {}) => {
    const d = `${days} working day${days === 1 ? '' : 's'}`;
    let body;
    if (bankPaise > 0 && walletPaise > 0) {
      body = `Your refund for ${o.orderNumber} has been initiated: ${rupees(bankPaise)} back to your bank account (in about ${d}) and ${rupees(walletPaise)} added to your Fooducia wallet (ready now).`;
    } else if (bankPaise > 0) {
      body = `Your refund of ${rupees(bankPaise)} for ${o.orderNumber} is on its way to your bank account — it usually arrives within ${d}.`;
    } else {
      body = `${rupees(walletPaise)} for ${o.orderNumber} has been added back to your Fooducia wallet — it's ready to use now.`;
    }
    return { title: 'Refund initiated 💸', body };
  },
  FEEDBACK_INVITE: (o) => ({
    title: 'How was your order? ⭐',
    body: `We'd love your feedback on ${o.orderNumber}. Tap to rate your order — it takes a moment.`,
  }),
  COMPLAINT_REPLY: (o, reply) => ({
    title: 'Update on your complaint 💬',
    body: `Our team replied about ${o.orderNumber}: ${reply}`,
  }),
};
