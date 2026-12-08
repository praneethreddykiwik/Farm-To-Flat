/**
 * Notification permission and WhatsApp consent (App Build List row 2, Rapture7 9 Dec 2026).
 *
 * At sign-up the app explains why it wants to send notifications ("we'll remind you before the
 * 9 PM cut-off and tell you when your bag is on its way") before the phone's own prompt, and offers
 * an unticked "Send my order updates on WhatsApp" box with a short privacy line. Both answers are
 * kept here, on the customer's consent record (OpsRecord kind 'consent', lib/consent.js), so they
 * sit beside the privacy-notice proof and, like it, hold no name, number or address:
 *
 *   contact: {
 *     whatsappOptIn: true | false | null    null = never answered
 *     whatsappAt, whatsappVia               when and where (signup / profile)
 *     notifications: 'granted' | 'denied' | 'not_now' | null
 *                                           not_now = "Not now" on our screen; the phone never asked
 *     notificationsAt, notificationsVia, platform
 *     history: [...]                        the last 20 changes, for proof
 *   }
 *
 * WHO MAY BE MESSAGED. `whatsappAllowed(customerId, kind)` is the one question every WhatsApp send
 * that is not about the customer's own order must ask. Reminders, offers and anything promotional
 * need the opt-in. Order updates (placed, on its way, delivered, refunds, complaints) are
 * TRANSACTIONAL and keep today's behaviour — sent to every customer, as WhatsApp allows for utility
 * messages about their own order — until the owner decides otherwise. msg91.sendTemplate() asks
 * this too, through a gate registered below, so a caller that forgets is still stopped.
 */
import { getOps, listOps, opsReady, putOps } from '../ops-store.js';
import { getCustomer, getCustomerIdByMobile, listCustomerRecords } from '../customer-store.js';
import { isErased } from './customer-history.js';
import { setWhatsappGate } from './msg91.js';

/** Kinds of WhatsApp message. Only TRANSACTIONAL goes out without the opt-in. */
export const WHATSAPP_KINDS = ['transactional', 'reminder', 'offer', 'marketing'];
export const NOTIFICATION_STATES = ['granted', 'denied', 'not_now'];

/** @returns {{ whatsappOptIn: boolean|null, whatsappAt: string|null, notifications: string|null, notificationsAt: string|null, platform: string|null, asked: boolean }} */
export function contactPrefsOf(customerId) {
  const c = (customerId && getOps('consent', customerId)?.contact) || {};
  const whatsappOptIn = typeof c.whatsappOptIn === 'boolean' ? c.whatsappOptIn : null;
  const notifications = NOTIFICATION_STATES.includes(c.notifications) ? c.notifications : null;
  return {
    whatsappOptIn,
    whatsappAt: c.whatsappAt || null,
    notifications,
    notificationsAt: c.notificationsAt || null,
    platform: c.platform || null,
    // The sign-up screen has been answered (either half): it is not shown again.
    asked: whatsappOptIn !== null || notifications !== null,
  };
}

/**
 * Save one or both answers. Durable (awaited): the customer is told it is saved only once it is.
 * @param {string} customerId
 * @param {{ whatsappOptIn?: boolean, notifications?: 'granted'|'denied'|'not_now', platform?: string, via: string }} input
 * @returns {Promise<{ prefs: ReturnType<typeof contactPrefsOf>, changed: { whatsapp: boolean, notifications: boolean } }>}
 */
export async function saveContactPrefs(
  customerId,
  { whatsappOptIn, notifications, platform, via },
) {
  const prev = getOps('consent', customerId) || { customerId };
  const before = prev.contact || {};
  const at = new Date().toISOString();
  const next = { ...before };
  const changed = { whatsapp: false, notifications: false };
  if (typeof whatsappOptIn === 'boolean' && whatsappOptIn !== before.whatsappOptIn) {
    Object.assign(next, { whatsappOptIn, whatsappAt: at, whatsappVia: via });
    changed.whatsapp = true;
  }
  if (notifications && notifications !== before.notifications) {
    Object.assign(next, { notifications, notificationsAt: at, notificationsVia: via });
    if (platform) next.platform = platform;
    changed.notifications = true;
  }
  if (changed.whatsapp || changed.notifications) {
    next.history = [
      ...(before.history || []),
      {
        at,
        via,
        ...(changed.whatsapp ? { whatsappOptIn } : {}),
        ...(changed.notifications ? { notifications } : {}),
      },
    ].slice(-20);
    const { id: _id, ...rest } = prev;
    await putOps('consent', customerId, { ...rest, customerId, contact: next });
  }
  return { prefs: contactPrefsOf(customerId), changed };
}

/**
 * May this customer be sent a WhatsApp message of this kind? Transactional order updates: yes
 * (unchanged behaviour). Anything else: only with the opt-in, never to a deleted account.
 * @param {string|null|undefined} customerId
 * @param {string} kind  one of WHATSAPP_KINDS (an unknown kind is treated as non-transactional)
 */
export function whatsappAllowed(customerId, kind) {
  if (kind === 'transactional') return true;
  if (!customerId) return false;
  const c = getCustomer(customerId);
  if (!c || isErased(c)) return false;
  return contactPrefsOf(customerId).whatsappOptIn === true;
}

// msg91.sendTemplate() only knows the mobile number; it asks through this gate.
setWhatsappGate((mobile, kind) =>
  whatsappAllowed(getCustomerIdByMobile(String(mobile || '').slice(-10)), kind),
);

/**
 * How many households can be reached, as of now: every live account, counted once. For the
 * Friday report — counts only, never who.
 */
export function contactCounts() {
  const live = listCustomerRecords().filter((c) => c && c.id && !isErased(c));
  const out = {
    households: live.length,
    notificationsAllowed: 0,
    notificationsRefused: 0,
    notificationsNotNow: 0,
    notificationsUnanswered: 0,
    whatsappYes: 0,
    whatsappNo: 0,
    whatsappUnanswered: 0,
  };
  // One pass over the consent records instead of a lookup per account.
  const byId = new Map(listOps('consent').map((r) => [r.id, r.contact || {}]));
  for (const c of live) {
    const p = byId.get(c.id) || {};
    if (p.notifications === 'granted') out.notificationsAllowed += 1;
    else if (p.notifications === 'denied') out.notificationsRefused += 1;
    else if (p.notifications === 'not_now') out.notificationsNotNow += 1;
    else out.notificationsUnanswered += 1;
    if (p.whatsappOptIn === true) out.whatsappYes += 1;
    else if (p.whatsappOptIn === false) out.whatsappNo += 1;
    else out.whatsappUnanswered += 1;
  }
  const pct = (n) => (live.length ? Math.round((n / live.length) * 1000) / 10 : null);
  return {
    ...out,
    notificationsAllowedPct: pct(out.notificationsAllowed),
    whatsappYesPct: pct(out.whatsappYes),
    // False while the OpsRecord table is missing: the answers cannot be stored, so 0 means nothing.
    stored: opsReady(),
  };
}

/** For the admin customer drawer. Labels, not codes. */
export function contactPrefsView(customerId) {
  const p = contactPrefsOf(customerId);
  const NOTIF = {
    granted: 'Allowed',
    denied: 'Refused',
    not_now: 'Not now (phone did not ask)',
  };
  return {
    whatsappOptIn: p.whatsappOptIn,
    whatsappLabel:
      p.whatsappOptIn === true ? 'Yes' : p.whatsappOptIn === false ? 'No' : 'Not answered',
    whatsappAt: p.whatsappAt,
    notifications: p.notifications,
    notificationsLabel: p.notifications ? NOTIF[p.notifications] : 'Not answered',
    notificationsAt: p.notificationsAt,
    platform: p.platform,
  };
}
