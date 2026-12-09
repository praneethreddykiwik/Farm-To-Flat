/**
 * Cut-off reminders (Rapture7 Build List row 22, 9 Dec 2026) — "order by 9 PM for tomorrow
 * morning" — and the evening "tomorrow's basket" push (row 9).
 *
 *   Slots:   in-app pushes at lunch (13:00), evening snack (17:00) and before dinner (20:00) IST,
 *            the same for everyone. Each slot has its own switch, time and wording in the admin
 *            (Friday report → Settings → Cut-off reminders). ON by default — the owner asked.
 *   Who:     households with the app's notifications on (a registered device) that have NOT muted
 *            reminders in Profile and have no order for tomorrow. Once they order, the rest of the
 *            day's reminders skip them.
 *   Limits:  at most `maxPerDay` server reminder pushes a day per household (cut-off slots + the
 *            tomorrow's-basket push); nothing in quiet hours (21:30–07:00); after `ignoredDays` days
 *            in a row with reminders but no tap and no order, only the `lastOnlySlot` one.
 *            The meal planner's evening prompts are scheduled ON THE PHONE (customer
 *            src/lib/reminders.js) and are not counted here — the server cannot see them.
 *   WhatsApp last call (20:30): only if the household has no order and opened no reminder that day,
 *            at most `whatsappMaxPerWeek` in 7 days, only with the template env var set
 *            (MSG91_WA_TEMPLATE_CUTOFF_REMINDER) AND the customer's WhatsApp opt-in
 *            (lib/contact-prefs.js `whatsappAllowed(customerId, 'reminder')`).
 *   Offer:   a household inside its second-order window gets the offer in the reminder (row 10).
 *
 * Each slot runs once per IST day: an OpsRecord 'reminder' row (id auto-YYYY-MM-DD-<slot>) is saved
 * to the database BEFORE anything is sent (review #17, 21 Nov 2026), so a restart cannot send twice.
 * A slot is not sent more than `graceMinutes` late (a restart at 6 PM does not send lunch).
 * Every send is a cutoff_reminder_sent event with slot, channel, design and community, which the
 * reminder lift report (lib/reminder-effect.js) reads.
 *
 * Reminder test A/B (row 11) is not built: `reminderDesignFor` is where a household's design will
 * be decided; today everyone is design A and every send records it.
 */
import { listOrders, listOrdersForCustomer } from '../store.js';
import { customersWithDevices, defaultAddress, getCustomer } from '../customer-store.js';
import { SETTINGS_DEFAULTS, getOps, getSettings, putOps, putOpsSoft } from '../ops-store.js';
import { emitNotification } from './notify.js';
import { sendTemplate, whatsappEnabled, cutoffReminderTemplate } from './msg91.js';
import { addDaysISO, istInstantMs, todayISO } from './dates.js';
import { listEvents, track } from './events.js';
import { isErased } from './customer-history.js';
import { reportError } from './sentry.js';
import { isLeader } from './leader.js';
import { secondOfferSentence, secondOfferStatus } from './launch-offer.js';
import { nudgeStateOf, suggestedBaskets } from './nudges.js';
import { whatsappAllowed } from './contact-prefs.js';

const HAS_ORDER = new Set(['PENDING_PAYMENT', 'CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY']);
const PLACED = new Set(['CONFIRMED', 'PACKING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
export const SLOT_KEYS = ['lunch', 'tea', 'evening'];
const HHMM = /^\d{2}:\d{2}$/;

/**
 * Row 11 (reminder test A/B) is not in scope yet. When it is, this decides a household's design and
 * the slots below read it; every reminder already records the design it went out under.
 * @param {string} _customerId
 * @returns {'A'|'B'}
 */
export const reminderDesignFor = (_customerId) => 'A';

/** The settings with every slot present and sane, whatever an older saved document holds. */
export function reminderSettings() {
  const s = getSettings('cutoffReminders');
  const defaults = SETTINGS_DEFAULTS.cutoffReminders.slots;
  const saved = Array.isArray(s.slots) ? s.slots : [];
  const slots = SLOT_KEYS.map((key) => {
    const d = defaults.find((x) => x.key === key);
    const v = saved.find((x) => x && x.key === key) || {};
    return {
      key,
      enabled: v.enabled !== undefined ? v.enabled === true : d.enabled,
      time: HHMM.test(v.time || '') ? v.time : d.time,
      title: String(v.title || d.title),
      body: String(v.body || d.body),
    };
  });
  return { ...s, slots };
}

const minutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};
/** Is an IST clock time inside the quiet hours (which may run past midnight)? */
export function inQuietHours(hhmm, s) {
  if (!HHMM.test(s.quietFrom || '') || !HHMM.test(s.quietTo || '')) return false;
  const t = minutes(hhmm);
  const a = minutes(s.quietFrom);
  const b = minutes(s.quietTo);
  return a <= b ? t >= a && t < b : t >= a || t < b;
}
const istClock = (now) => new Date(now + 330 * 60e3).toISOString().slice(11, 16);

/**
 * Everything one run needs, read once: today's sends per household, opens, WhatsApp this week, and
 * the reminder/order history for the "ignored days" rule. One pass over the events, not one per
 * household.
 */
function dayContext(now) {
  const today = todayISO(now);
  const tomorrow = addDaysISO(today, 1);
  const since = istInstantMs(addDaysISO(today, -14), '00:00');
  const events = listEvents({ fromMs: since, toMs: now + 60e3 });
  const pushesToday = new Map();
  const openedToday = new Set();
  const basketPushedToday = new Set(); // WP-8: one tomorrow's-basket push per household per day
  const waWeek = new Map();
  const sentDays = new Map(); // cid → Set of IST days with a reminder
  const openDays = new Map();
  const weekAgo = now - 7 * 864e5;
  const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const add = (m, k, v) => (m.get(k) || m.set(k, new Set()).get(k)).add(v);
  for (const e of events) {
    if (!e.customerId) continue;
    const day = todayISO(Date.parse(e.at));
    if (e.name === 'cutoff_reminder_sent') {
      if (e.props?.channel === 'whatsapp') {
        if (Date.parse(e.at) >= weekAgo) bump(waWeek, e.customerId);
      } else {
        if (day === today) bump(pushesToday, e.customerId);
        add(sentDays, e.customerId, day);
      }
    } else if (e.name === 'tomorrow_basket_prompt_sent' && e.props?.channel === 'push') {
      if (day === today) {
        bump(pushesToday, e.customerId);
        basketPushedToday.add(e.customerId);
      }
    } else if (e.name === 'cutoff_reminder_opened') {
      if (day === today) openedToday.add(e.customerId);
      add(openDays, e.customerId, day);
    }
  }
  const orderDays = new Map();
  for (const o of listOrders()) {
    if (!o.customerId || !(PLACED.has(o.status) || o.status === 'CANCELLED')) continue;
    add(orderDays, o.customerId, todayISO(Date.parse(o.createdAt)));
  }
  return {
    today,
    tomorrow,
    pushesToday,
    openedToday,
    basketPushedToday,
    waWeek,
    sentDays,
    openDays,
    orderDays,
  };
}

/** Were the household's last `n` reminder days (before today) all without a tap or an order? */
function ignoredStreak(cid, n, ctx) {
  if (!(n > 0)) return false;
  const days = [...(ctx.sentDays.get(cid) || [])]
    .filter((d) => d < ctx.today)
    .sort()
    .slice(-n);
  if (days.length < n) return false;
  const opened = ctx.openDays.get(cid) || new Set();
  const ordered = ctx.orderDays.get(cid) || new Set();
  return days.every((d) => !opened.has(d) && !ordered.has(d));
}

const hasOrderFor = (cid, date) =>
  listOrdersForCustomer(cid).some((o) => o.deliveryDate === date && HAS_ORDER.has(o.status));

/**
 * Why a household would NOT get a push reminder now, or null when it would.
 * @returns {null|'gone'|'muted'|'ordered'|'cap'}
 */
function whyNot(cid, ctx, s) {
  const c = getCustomer(cid);
  if (!c || isErased(c) || getOps('deletion', cid)) return 'gone';
  if (nudgeStateOf(cid).remindersMuted) return 'muted';
  if (hasOrderFor(cid, ctx.tomorrow)) return 'ordered';
  if ((ctx.pushesToday.get(cid) || 0) >= (Number(s.maxPerDay) || 3)) return 'cap';
  return null;
}

/** Who a slot would reach right now, for the admin preview. */
export function reminderAudience(now = Date.now()) {
  const s = reminderSettings();
  const ctx = dayContext(now);
  let reach = 0;
  let ordered = 0;
  let muted = 0;
  for (const cid of customersWithDevices()) {
    const why = whyNot(cid, ctx, s);
    if (why === 'ordered') ordered += 1;
    else if (why === 'muted') muted += 1;
    else if (!why) reach += 1;
  }
  const sentToday = Object.fromEntries(
    SLOT_KEYS.map((k) => [k, !!getOps('reminder', `auto-${ctx.today}-${k}`)]),
  );
  sentToday.whatsapp = !!getOps('reminder', `auto-${ctx.today}-whatsapp`);
  return {
    reach,
    alreadyOrdered: ordered,
    muted,
    forDate: ctx.tomorrow,
    sentToday,
    whatsappReady: !!(whatsappEnabled && cutoffReminderTemplate),
  };
}

/** Is a slot due now (its time passed today, within the grace, outside quiet hours)? */
function due(time, now, s, today) {
  const at = istInstantMs(today, time);
  const grace = (Number(s.graceMinutes) || 45) * 60e3;
  return (
    now >= at && now <= at + grace && !inQuietHours(time, s) && !inQuietHours(istClock(now), s)
  );
}

/** Save the marker durably before anything is sent; false = do not send (review #17). */
async function claim(id, marker) {
  try {
    await putOps('reminder', id, marker);
    return true;
  } catch (e) {
    reportError(e, { scope: 'cutoff-reminder', what: 'sent-marker' });
    return false;
  }
}

/**
 * Send one slot's reminder if it is due and has not gone out today. Returns how many were sent.
 * @param {'lunch'|'tea'|'evening'} slotKey
 * @param {number} [now]
 * @param {{ force?: boolean }} [opts]  force = "Send now" from the admin: ignores time and switches,
 *   never the per-household rules (muted, ordered, daily cap)
 */
export async function runReminderSlot(slotKey, now = Date.now(), { force = false } = {}) {
  const s = reminderSettings();
  const slot = s.slots.find((x) => x.key === slotKey);
  if (!slot) return 0;
  if (!force && (!s.enabled || !slot.enabled)) return 0;
  const today = todayISO(now);
  const doneId = `auto-${today}-${slot.key}`;
  if (getOps('reminder', doneId)) return 0;
  if (!force && !due(slot.time, now, s, today)) return 0;
  const marker = { at: new Date(now).toISOString(), channel: 'PUSH', communityId: null };
  if (!(await claim(doneId, { ...marker, slot: slot.key, by: 'system', note: 'sending' })))
    return 0;

  const ctx = dayContext(now);
  let sent = 0;
  let skipped = 0;
  for (const cid of customersWithDevices()) {
    if (whyNot(cid, ctx, s)) {
      skipped += 1;
      continue;
    }
    if (slot.key !== s.lastOnlySlot && ignoredStreak(cid, Number(s.ignoredDays), ctx)) {
      skipped += 1;
      continue;
    }
    const offer = s.includeOffer !== false ? secondOfferStatus(cid, now) : null;
    emitNotification(cid, {
      type: 'CUTOFF_REMINDER',
      title: slot.title,
      body: offer ? `${slot.body} ${secondOfferSentence(offer)}` : slot.body,
      data: { action: 'shop', reminder: today, slot: slot.key },
    });
    const community = defaultAddress(cid)?.communityId || null;
    track(
      'cutoff_reminder_sent',
      {
        channel: 'push',
        slot: slot.key,
        design: reminderDesignFor(cid),
        sent_at: new Date(now).toISOString(),
        has_order_for_tomorrow: false,
        community_id: community,
        with_offer: !!offer,
      },
      { customerId: cid, at: new Date(now).toISOString() },
    );
    if (offer)
      track(
        'offer_reminder_shown',
        { surface: 'reminder', days_left: offer.daysLeft },
        { customerId: cid, at: new Date(now).toISOString() },
      );
    ctx.pushesToday.set(cid, (ctx.pushesToday.get(cid) || 0) + 1);
    sent += 1;
  }
  // The slot in the Routine log, so orders before/after it are compared.
  putOpsSoft('reminder', doneId, {
    ...marker,
    slot: slot.key,
    by: force ? 'admin' : 'system',
    note: `Cut-off reminder (${slot.key}, ${slot.time}) · sent ${sent}, skipped ${skipped}`,
  });
  return sent;
}

/** The customer's WhatsApp opt-in (Build List row 2, lib/contact-prefs.js); any error means no. */
function whatsappAllowedFor(cid) {
  try {
    return whatsappAllowed(cid, 'reminder') === true;
  } catch {
    return false;
  }
}

/**
 * The 8:30 PM WhatsApp last call. Returns how many were sent.
 * @param {number} [now]
 * @param {{ force?: boolean }} [opts]
 */
export async function runWhatsappLastCall(now = Date.now(), { force = false } = {}) {
  const s = reminderSettings();
  if (!force && (!s.enabled || !s.whatsappEnabled)) return 0;
  if (!whatsappEnabled || !cutoffReminderTemplate) return 0;
  const today = todayISO(now);
  const doneId = `auto-${today}-whatsapp`;
  if (getOps('reminder', doneId)) return 0;
  const time = HHMM.test(s.whatsappTime || '') ? s.whatsappTime : '20:30';
  if (!force && !due(time, now, s, today)) return 0;
  const marker = { at: new Date(now).toISOString(), channel: 'WHATSAPP', communityId: null };
  if (!(await claim(doneId, { ...marker, slot: 'whatsapp_last_call', note: 'sending' }))) return 0;
  const ctx = dayContext(now);
  const perWeek = Number(s.whatsappMaxPerWeek) || 2;
  let sent = 0;
  for (const cid of customersWithDevices()) {
    const c = getCustomer(cid);
    if (!c?.mobile || isErased(c) || getOps('deletion', cid)) continue;
    if (nudgeStateOf(cid).remindersMuted || hasOrderFor(cid, ctx.tomorrow)) continue;
    if (ctx.openedToday.has(cid) || (ctx.waWeek.get(cid) || 0) >= perWeek) continue;
    if (!whatsappAllowedFor(cid)) continue;
    // `kind` lets the sender refuse it again without opt-in; a skipped or failed send is not
    // recorded as sent.
    const args = /** @type {any} */ ({
      mobile: c.mobile,
      template: cutoffReminderTemplate,
      params: [String(c.name || 'there').split(/\s+/)[0]],
      kind: 'reminder',
    });
    const r = await sendTemplate(args).catch((e) => {
      reportError(e, { scope: 'cutoff-reminder', what: 'whatsapp' });
      return { skipped: 'SEND_FAILED' };
    });
    if (/** @type {any} */ (r)?.skipped) continue;
    track(
      'cutoff_reminder_sent',
      {
        channel: 'whatsapp',
        slot: 'whatsapp_last_call',
        design: reminderDesignFor(cid),
        sent_at: new Date(now).toISOString(),
        has_order_for_tomorrow: false,
        community_id: defaultAddress(cid)?.communityId || null,
      },
      { customerId: cid, at: new Date(now).toISOString() },
    );
    sent += 1;
  }
  putOpsSoft('reminder', doneId, {
    ...marker,
    slot: 'whatsapp_last_call',
    by: force ? 'admin' : 'system',
    note: `WhatsApp last call · sent ${sent}`,
  });
  return sent;
}

/**
 * The evening "Tomorrow's basket is ready: ₹X" push (row 9). Off by default (admin switch). It
 * only opens the filled basket in the app — nothing is ordered without checkout.
 * @param {number} [now]
 * @param {{ force?: boolean }} [opts]
 */
export async function runTomorrowBasketPush(now = Date.now(), { force = false } = {}) {
  const tb = getSettings('tomorrowBasket');
  // WP-8: households that chose their mornings asked for this push, so it goes to them whenever the
  // feature is on (`pushForChosenDays`); everyone else only with the general `pushEnabled` switch.
  const forChosen = tb.pushForChosenDays !== false;
  if (!force && (!tb.enabled || (!tb.pushEnabled && !forChosen))) return 0;
  const s = reminderSettings();
  const today = todayISO(now);
  // Two runs a day at most: the general one (everyone, when `pushEnabled`) and the chosen-mornings
  // one. Each has its own marker, so switching the general push on later the same day still sends;
  // nobody gets the push twice (basketPushedToday).
  const general = force || !!tb.pushEnabled;
  const doneId = general ? `basket-${today}` : `basket-chosen-${today}`;
  if (getOps('reminder', doneId)) return 0;
  const time = HHMM.test(tb.pushTime || '') ? tb.pushTime : '18:30';
  if (!force && !due(time, now, s, today)) return 0;
  const marker = { at: new Date(now).toISOString(), channel: 'PUSH', communityId: null };
  if (!(await claim(doneId, { ...marker, slot: 'evening_before', note: 'sending' }))) return 0;
  const ctx = dayContext(now);
  let sent = 0;
  for (const cid of customersWithDevices()) {
    const st = nudgeStateOf(cid);
    if (whyNot(cid, ctx, s) || st.tomorrowBasketOff || ctx.basketPushedToday.has(cid)) continue;
    const sug = suggestedBaskets(cid, ctx.tomorrow);
    // Chose mornings: only on those mornings, usual basket first. Never chose: the general switch.
    if (st.days) {
      if (!sug.chosenDay) continue;
    } else if (!general) continue;
    const pick =
      sug.chosenDay && sug.usual
        ? { choice: 'usual', b: sug.usual }
        : sug.sameWeekday
          ? { choice: 'same_weekday', b: sug.sameWeekday }
          : sug.lastOrder
            ? { choice: 'last_order', b: sug.lastOrder }
            : null;
    if (!pick || sug.alreadyOrdered) continue;
    const rupees = `₹${Math.round(Number(pick.b.totalPaise) / 100).toLocaleString('en-IN')}`;
    emitNotification(cid, {
      type: 'TOMORROW_BASKET',
      title: `Tomorrow’s basket is ready: ${rupees}`,
      body:
        pick.choice === 'usual'
          ? 'Your usual basket. Confirm to open it in your basket, edit it, or skip. Order by 9 PM — nothing is charged until you check out.'
          : pick.choice === 'same_weekday'
            ? `Same as last ${sug.weekdayName}. Confirm to open it in your basket, edit it, or skip. Order by 9 PM.`
            : 'Same as your last order. Confirm to open it in your basket, edit it, or skip. Order by 9 PM.',
      data: { date: ctx.tomorrow, choice: pick.choice, reminder: today },
    });
    track(
      'tomorrow_basket_prompt_sent',
      {
        day: ctx.tomorrow,
        basket_value: Number(pick.b.totalPaise),
        channel: 'push',
        choice: pick.choice,
        sent_at: new Date(now).toISOString(),
      },
      { customerId: cid, at: new Date(now).toISOString() },
    );
    ctx.pushesToday.set(cid, (ctx.pushesToday.get(cid) || 0) + 1);
    sent += 1;
  }
  putOpsSoft('reminder', doneId, {
    ...marker,
    slot: 'evening_before',
    by: force ? 'admin' : 'system',
    note: `Tomorrow’s basket push · sent ${sent}`,
  });
  return sent;
}

/** Everything due this minute, in time order. */
export async function runDueReminders(now = Date.now()) {
  let n = 0;
  const jobs = [
    ...reminderSettings().slots.map((x) => ({
      time: x.time,
      run: () => runReminderSlot(x.key, now),
    })),
    {
      time: getSettings('tomorrowBasket').pushTime || '18:30',
      run: () => runTomorrowBasketPush(now),
    },
    { time: reminderSettings().whatsappTime || '20:30', run: () => runWhatsappLastCall(now) },
  ].sort((a, b) => (a.time < b.time ? -1 : 1));
  for (const j of jobs) n += await j.run();
  return n;
}

let timer = null;
/** Check every minute. Never holds the process open. */
export function startCutoffReminders(everyMs = 60e3) {
  if (timer) return timer;
  timer = setInterval(() => {
    if (!isLeader()) return; // one instance sends (review #14)
    runDueReminders().catch((e) => reportError(e, { scope: 'cutoff-reminder' }));
  }, everyMs);
  timer.unref?.();
  return timer;
}
