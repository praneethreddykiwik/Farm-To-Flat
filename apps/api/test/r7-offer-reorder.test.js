/**
 * Rapture7 Build List rows 9, 10, 17, 22 and 23 (9 Dec 2026), end to end through the HTTP API:
 *   - the launch offer stays OFF by default; switched on it runs per community (six weeks from
 *     that community's launch date), shows the second-order offer only to the right household,
 *     carries it on the first "Delivered" push, and gives the first order's free item at ₹0;
 *   - the referral minimum voids the reward on a first order below it;
 *   - tomorrow's basket suggests the same-weekday and last lists at today's prices, sold-out
 *     items left out, and never places anything;
 *   - cut-off reminders: three slots ON by default, muted / ordered / capped / quiet-hours /
 *     ignored-days households skipped, the offer in the reminder, no WhatsApp without opt-in;
 *   - the reminder lift by slot, channel and community, and D3 / D4.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
// Seed meat and eggs stay on sale here (see test/setup/open-meat.js).
await (await import('./setup/open-meat.js')).openMeatSection();
const { createOrder, getOrder, listProducts, updatePaymentSettings, updateProduct } = await import(
  '../src/store.js'
);
const { getOps, putOpsSoft, saveSettings, getSettings, SETTINGS_DEFAULTS } = await import(
  '../src/ops-store.js'
);
const { listEvents, track } = await import('../src/lib/events.js');
const { offerWindow, secondOfferSentence, secondOfferStatus, launchOfferFor } = await import(
  '../src/lib/launch-offer.js'
);
const { rewardReferral } = await import('../src/lib/growth.js');
const { inQuietHours, runReminderSlot, runWhatsappLastCall, runTomorrowBasketPush } = await import(
  '../src/lib/reminders.js'
);
const { reminderLift } = await import('../src/lib/reminder-effect.js');
const { secondOfferConversion, tomorrowBasketConversion, suggestedBaskets } = await import(
  '../src/lib/nudges.js'
);
const { addDaysISO, istInstantMs, todayISO, weekdayOf } = await import('../src/lib/dates.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
// From the start of today (IST), not from when the file started: a reminder slot is recorded at
// its own time (13:01 for lunch), so a run after 1 PM made the event look older than the test and
// the check failed — it passed only when CI happened to run in the morning.
const T0 = Math.min(Date.now() - 1000, istInstantMs(todayISO(), '00:00'));
const evs = (name, cid) =>
  listEvents({ fromMs: T0, toMs: Infinity, name }).filter((e) => !cid || e.customerId === cid);

async function shopper({ device = true } = {}) {
  const mobile = `93470${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const me = await request(app).get('/api/v1/me').set(auth(token));
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${300 + seq}`, floor: '2' });
  if (device)
    await request(app)
      .post('/api/v1/devices')
      .set(auth(token))
      .send({ expoPushToken: `ExponentPushToken[r7${mobile}]` });
  return { mobile, token, id: me.body.customer.id, addressId: a.body.address.id, community: com };
}

const sellable = () =>
  listProducts().filter(
    (p) => p.isActive !== false && (p.availability || 'AVAILABLE') === 'AVAILABLE',
  );

async function fillBasket(ctx) {
  for (const p of sellable()) {
    const put = await request(app)
      .put('/api/v1/cart/items')
      .set(auth(ctx.token))
      .send({ productId: p.id, quantity: 3 });
    if (put.status >= 400) continue;
    const cart = await request(app).get('/api/v1/cart').set(auth(ctx.token));
    if (cart.body.cart?.meetsMinimum && cart.body.cart.items.length >= 3) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${ctx.addressId}`)
    .set(auth(ctx.token));
  return w.body.windows.find((x) => x.isOpen);
}

async function placeOrder(ctx) {
  const win = await fillBasket(ctx);
  return request(app).post('/api/v1/orders').set(auth(ctx.token)).send({
    addressId: ctx.addressId,
    deliveryDate: win.date,
    window: win.window,
    paymentMethod: 'COD',
  });
}

async function deliver(orderId) {
  await request(app).patch(`${A}/orders/${orderId}/status`).send({ status: 'PACKING' });
  await request(app).patch(`${A}/orders/${orderId}/status`).send({ status: 'OUT_FOR_DELIVERY' });
  const o = getOrder(orderId);
  const r = await request(app)
    .post(`${A}/orders/${orderId}/deliver`)
    .send({ otp: o.deliveryOtp, collectedPaise: Number(o.totalPaise) });
  expect(r.status).toBe(200);
  return r.body.order;
}

/** A past order straight into the store (delivered on `date`). */
function pastOrder(ctx, date, lines, status = 'DELIVERED') {
  return createOrder({
    customerId: ctx.id,
    customerName: 'Test',
    mobile: ctx.mobile,
    communityId: ctx.community.id,
    deliveryDate: date,
    window: 'MORNING',
    lines,
    status,
    paymentMethod: 'COD',
    createdAt: new Date(istInstantMs(addDaysISO(date, -1), '18:00')).toISOString(),
  });
}

const offerOn = (patch = {}) =>
  saveSettings('launchOffer', {
    enabled: true,
    startDate: addDaysISO(todayISO(), -10),
    endDate: addDaysISO(todayISO(), 30),
    communityStartDates: {},
    ...patch,
  });
const offerOff = () => saveSettings('launchOffer', { enabled: false, freeItemEnabled: false });

beforeAll(() => {
  updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000, deliveryOtpEnabled: true });
});

describe('launch offer (rows 10 and 17)', () => {
  it('ships switched off, with the pop-up, banner and delivered line ready', () => {
    const d = SETTINGS_DEFAULTS.launchOffer;
    expect(d.enabled).toBe(false);
    expect(d.freeItemEnabled).toBe(false);
    expect(d).toMatchObject({
      popupEnabled: true,
      bannerEnabled: true,
      deliveredPushEnabled: true,
    });
    expect(SETTINGS_DEFAULTS.growth.referralMinOrderPaise).toBe(0);
  });

  it('runs six weeks from a community’s own launch date, the global dates elsewhere', () => {
    const s = { ...SETTINGS_DEFAULTS.launchOffer, communityStartDates: { c1: '2027-01-04' } };
    expect(offerWindow(s, 'c1')).toEqual({
      startDate: '2027-01-04',
      endDate: '2027-02-14',
      perCommunity: true,
    });
    expect(offerWindow(s, 'c2')).toMatchObject({ startDate: s.startDate, perCommunity: false });
  });

  it('a community whose launch is next month has no offer today; the cart shows none', async () => {
    const s = await shopper();
    await offerOn({ communityStartDates: { [s.community.id]: addDaysISO(todayISO(), 20) } });
    await fillBasket(s);
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    expect(cart.body.cart.offer).toBeNull();
    await offerOn({ communityStartDates: { [s.community.id]: addDaysISO(todayISO(), -3) } });
    const again = await request(app).get('/api/v1/cart').set(auth(s.token));
    expect(again.body.cart.offer.type).toBe('LAUNCH_FIRST');
    await offerOff();
  });

  it('nobody sees the second-order offer while it is off; on, only after the first delivery', async () => {
    const s = await shopper();
    const none = await request(app).get('/api/v1/nudges').set(auth(s.token));
    expect(none.status).toBe(200);
    expect(none.body.offer).toBeNull();
    expect(none.body.prefs).toEqual({
      remindersMuted: false,
      tomorrowBasketOff: false,
      days: null,
      hasUsual: false,
    });

    await offerOn();
    const o = await placeOrder(s);
    expect(o.status).toBe(201);
    expect((await request(app).get('/api/v1/nudges').set(auth(s.token))).body.offer).toBeNull();

    await deliver(o.body.order.id);
    const n = await request(app).get('/api/v1/nudges').set(auth(s.token));
    expect(n.body.offer).toMatchObject({
      pct: 10,
      lowPct: 5,
      thresholdPaise: '40000',
      capPaise: '5000',
      withinDays: 7,
      showPopup: true,
      showBanner: true,
    });
    expect(n.body.offer.daysLeft).toBe(6);
    // The "Delivered" push carries the offer, numbers from the settings, once.
    const feed = await request(app).get('/api/v1/notifications').set(auth(s.token));
    const delivered = JSON.stringify(feed.body);
    expect(delivered).toContain('10% off your second order of ₹400 or more (up to ₹50)');
    expect(delivered).not.toMatch(/undefined|NaN|null%/);
    expect(evs('offer_reminder_shown', s.id)[0].props.surface).toBe('delivered_push');

    // The pop-up is shown once per household.
    const seen = await request(app).post('/api/v1/nudges/offer-popup-seen').set(auth(s.token));
    expect(seen.status).toBe(200);
    const after = await request(app).get('/api/v1/nudges').set(auth(s.token));
    expect(after.body.offer.showPopup).toBe(false);

    // The offer the cart applies is the server's own, and it ends once used.
    expect(launchOfferFor(s.id, 50000)?.type).toBe('LAUNCH_SECOND');
    const second = await placeOrder(s);
    expect(second.status).toBe(201);
    expect(getOps('orderAttr', second.body.order.id).discountType).toBe('LAUNCH_SECOND');
    expect((await request(app).get('/api/v1/nudges').set(auth(s.token))).body.offer).toBeNull();
    await offerOff();
  });

  it('the banner and pop-up switches reach the app', async () => {
    const s = await shopper();
    await offerOn({ popupEnabled: false, bannerEnabled: false });
    const o = await placeOrder(s);
    await deliver(o.body.order.id);
    const n = await request(app).get('/api/v1/nudges').set(auth(s.token));
    expect(n.body.offer).toMatchObject({ showPopup: false, showBanner: false });
    await offerOn({ popupEnabled: true, bannerEnabled: true });
    await offerOff();
  });

  it('reads plainly at the end of the window', () => {
    const st = {
      pct: 10,
      lowPct: 0,
      thresholdPaise: 0,
      capPaise: 0,
      msLeft: 5 * 3600e3 + 1,
      daysLeft: 0,
      hoursLeft: 5,
    };
    expect(secondOfferSentence(/** @type {any} */ (st))).toBe(
      '10% off your second order — 6 h left.',
    );
  });

  it('gives the first order’s free item at ₹0, and only the first order', async () => {
    const s = await shopper();
    const gift = sellable()[sellable().length - 1];
    const bad = await request(app)
      .put(`${A}/business/settings/launchOffer`)
      .send({ freeItemEnabled: true, freeItemProductId: 'no-such-product' });
    expect(bad.status).toBe(422);
    await offerOn({ freeItemEnabled: true, freeItemProductId: gift.id, freeItemQuantity: 1 });
    await fillBasket(s);
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    expect(cart.body.cart.freeItem).toMatchObject({ productId: gift.id, source: 'LAUNCH_FIRST' });
    const o = await placeOrder(s);
    expect(o.status).toBe(201);
    const line = getOrder(o.body.order.id).items.find((l) => l.free);
    expect(line).toMatchObject({ productId: gift.id, lineTotalPaise: 0 });
    await deliver(o.body.order.id);
    await fillBasket(s);
    const next = await request(app).get('/api/v1/cart').set(auth(s.token));
    expect(next.body.cart.freeItem).toBeNull();
    await offerOff();
  });
});

describe('referral minimum (row 17)', () => {
  it('a first order below the minimum pays no reward; the minimum in force at the invite counts', async () => {
    await request(app).put(`${A}/growth/settings`).send({ referralMinOrderPaise: 30000 });
    expect(getSettings('growth').referralMinOrderPaise).toBe(30000);
    putOpsSoft('referral', 'cust_small', {
      refereeId: 'cust_small',
      referrerId: 'cust_inviter',
      orderId: 'ord_small',
      status: 'PENDING',
      minOrderPaise: 30000,
      referrerRewardPaise: 3000,
      refereeRewardPaise: 3000,
    });
    rewardReferral({
      id: 'ord_small',
      customerId: 'cust_small',
      status: 'DELIVERED',
      subtotalPaise: 29900,
    });
    expect(getOps('referral', 'cust_small')).toMatchObject({
      status: 'VOID',
      reason: 'BELOW_MINIMUM',
    });
    const neg = await request(app).put(`${A}/growth/settings`).send({ referralMinOrderPaise: -1 });
    expect(neg.status).toBe(422);
    await request(app).put(`${A}/growth/settings`).send({ referralMinOrderPaise: 0 });
  });
});

describe('tomorrow’s basket (row 9)', () => {
  it('suggests the same-weekday list and the last list at today’s prices, sold-out left out', async () => {
    const s = await shopper();
    const [a, b, c] = sellable();
    const tomorrow = addDaysISO(todayISO(), 1);
    const lastWeek = addDaysISO(tomorrow, -7);
    const yesterday = addDaysISO(todayISO(), -1);
    pastOrder(s, lastWeek, [
      { productId: a.id, quantity: a.increment },
      { productId: b.id, quantity: b.increment },
    ]);
    pastOrder(s, yesterday, [{ productId: c.id, quantity: c.increment }]);
    // A cancelled order is no one's list.
    pastOrder(s, addDaysISO(todayISO(), -2), [{ productId: a.id, quantity: 9 }], 'CANCELLED');
    updateProduct(b.id, { availability: 'SOLD_OUT' });
    try {
      const r = await request(app).get('/api/v1/nudges/tomorrow-basket').set(auth(s.token));
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ enabled: true, off: false, forDate: tomorrow });
      expect(r.body.weekday).toBe(weekdayOf(tomorrow));
      expect(r.body.sameWeekday.deliveryDate).toBe(lastWeek);
      expect(r.body.sameWeekday.items.map((i) => i.productId)).toEqual([a.id]);
      expect(r.body.sameWeekday.unavailableCount).toBe(1);
      expect(r.body.sameWeekday.totalPaise).toBe(
        String(Math.round(a.pricePaise * Number(a.increment))),
      );
      expect(r.body.lastOrder.items.map((i) => i.productId)).toEqual([c.id]);
      // Nothing was put in the basket or ordered.
      const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
      expect(cart.body.cart.items).toHaveLength(0);
    } finally {
      updateProduct(b.id, { availability: 'AVAILABLE' });
    }
    // A date outside tomorrow…a week ahead falls back to tomorrow; junk is refused.
    const far = await request(app)
      .get(`/api/v1/nudges/tomorrow-basket?date=${addDaysISO(todayISO(), 30)}`)
      .set(auth(s.token));
    expect(far.body.forDate).toBe(tomorrow);
    const junk = await request(app)
      .get('/api/v1/nudges/tomorrow-basket?date=monday')
      .set(auth(s.token));
    expect(junk.status).toBe(422);
  });

  it('a new household gets no suggestion; the same order is never offered twice', async () => {
    const s = await shopper();
    const empty = suggestedBaskets(s.id, addDaysISO(todayISO(), 1));
    expect(empty).toMatchObject({ sameWeekday: null, lastOrder: null });
    const [a] = sellable();
    pastOrder(s, addDaysISO(todayISO(), -6), [{ productId: a.id, quantity: a.increment }]);
    const one = suggestedBaskets(s.id, addDaysISO(todayISO(), 1));
    expect(one.sameWeekday).not.toBeNull();
    expect(one.lastOrder).toBeNull();
  });

  it('“don’t show again” is saved per household and can be turned back on; other keys refused', async () => {
    const s = await shopper();
    const off = await request(app)
      .put('/api/v1/nudges/prefs')
      .set(auth(s.token))
      .send({ tomorrowBasketOff: true });
    expect(off.body.prefs.tomorrowBasketOff).toBe(true);
    const r = await request(app).get('/api/v1/nudges/tomorrow-basket').set(auth(s.token));
    expect(r.body.off).toBe(true);
    const on = await request(app)
      .put('/api/v1/nudges/prefs')
      .set(auth(s.token))
      .send({ tomorrowBasketOff: false });
    expect(on.body.prefs.tomorrowBasketOff).toBe(false);
    const bad = await request(app)
      .put('/api/v1/nudges/prefs')
      .set(auth(s.token))
      .send({ isAdmin: true });
    expect(bad.status).toBe(422);
    expect((await request(app).get('/api/v1/nudges')).status).toBe(401);
  });

  it('the evening push is off by default; switched on it opens a basket, it never orders', async () => {
    expect(SETTINGS_DEFAULTS.tomorrowBasket.pushEnabled).toBe(false);
    const s = await shopper();
    const [a] = sellable();
    const day = addDaysISO(todayISO(), 40);
    // Delivered a week before the morning the push is for.
    pastOrder(s, addDaysISO(day, -6), [{ productId: a.id, quantity: a.increment }]);
    const at = istInstantMs(day, '18:35');
    expect(await runTomorrowBasketPush(at)).toBe(0);
    await saveSettings('tomorrowBasket', { pushEnabled: true });
    const n = await runTomorrowBasketPush(at);
    expect(n).toBeGreaterThanOrEqual(1);
    const feed = await request(app).get('/api/v1/notifications').set(auth(s.token));
    const note = feed.body.notifications.find((x) => x.type === 'TOMORROW_BASKET');
    expect(note.title).toMatch(/^Tomorrow’s basket is ready: ₹\d/);
    expect(note.data).toMatchObject({ choice: 'same_weekday' });
    const sent = evs('tomorrow_basket_prompt_sent', s.id);
    expect(sent[0].props).toMatchObject({ channel: 'push', choice: 'same_weekday' });
    // Nothing was ordered or put in the basket by the push.
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    expect(cart.body.cart.items).toHaveLength(0);
    await saveSettings('tomorrowBasket', { pushEnabled: false });
  });
});

describe('cut-off reminders (row 22)', () => {
  it('three slots ON at 1 PM, 5 PM and 8 PM, with copy inside the rules', () => {
    const s = SETTINGS_DEFAULTS.cutoffReminders;
    expect(s.enabled).toBe(true);
    expect(s.slots.map((x) => [x.key, x.time, x.enabled])).toEqual([
      ['lunch', '13:00', true],
      ['tea', '17:00', true],
      ['evening', '20:00', true],
    ]);
    const copy = JSON.stringify(s.slots);
    expect(copy).toContain('9 PM');
    expect(copy).not.toMatch(/5:30|picked|pluck|organic|instant|cheapest|zero waste/i);
  });

  it('quiet hours run past midnight', () => {
    const q = { quietFrom: '21:30', quietTo: '07:00' };
    expect(inQuietHours('22:00', q)).toBe(true);
    expect(inQuietHours('06:59', q)).toBe(true);
    expect(inQuietHours('07:00', q)).toBe(false);
    expect(inQuietHours('20:00', q)).toBe(false);
  });

  it('skips muted and ordered households, carries the offer, records slot and community', async () => {
    const muted = await shopper();
    const idle = await shopper();
    const ordered = await shopper();
    const withOffer = await shopper();
    await request(app)
      .put('/api/v1/nudges/prefs')
      .set(auth(muted.token))
      .send({ remindersMuted: true });
    const o = await placeOrder(ordered);
    expect(o.status).toBe(201);
    await offerOn();
    const first = await placeOrder(withOffer);
    await deliver(first.body.order.id);

    const sent = await runReminderSlot('lunch', istInstantMs(todayISO(), '13:01'));
    expect(sent).toBeGreaterThanOrEqual(2);
    const to = new Set(evs('cutoff_reminder_sent').map((e) => e.customerId));
    expect(to.has(idle.id)).toBe(true);
    expect(to.has(muted.id)).toBe(false);
    if (getOrder(o.body.order.id).deliveryDate === addDaysISO(todayISO(), 1))
      expect(to.has(ordered.id)).toBe(false);
    const ev = evs('cutoff_reminder_sent', idle.id)[0];
    expect(ev.props).toMatchObject({
      channel: 'push',
      slot: 'lunch',
      design: 'A',
      community_id: idle.community.id,
      with_offer: false,
    });
    const offered = evs('cutoff_reminder_sent', withOffer.id)[0];
    expect(offered.props.with_offer).toBe(true);
    const feed = await request(app).get('/api/v1/notifications').set(auth(withOffer.token));
    expect(JSON.stringify(feed.body)).toContain('% off your second order');
    expect(
      evs('offer_reminder_shown', withOffer.id).some((e) => e.props.surface === 'reminder'),
    ).toBe(true);
    // Once a day per slot.
    expect(await runReminderSlot('lunch', istInstantMs(todayISO(), '13:05'))).toBe(0);
    await offerOff();
  });

  it('never late beyond the grace, never in quiet hours, never past the daily cap', async () => {
    const s = await shopper();
    const day = addDaysISO(todayISO(), 50);
    // 6 PM is too late for the 1 PM slot.
    expect(await runReminderSlot('lunch', istInstantMs(day, '18:00'))).toBe(0);
    expect(getOps('reminder', `auto-${day}-lunch`)).toBeNull();
    // A slot moved into quiet hours does not go.
    const slots = getSettings('cutoffReminders').slots.map((x) =>
      x.key === 'evening' ? { ...x, time: '22:00' } : x,
    );
    await saveSettings('cutoffReminders', { slots });
    expect(await runReminderSlot('evening', istInstantMs(day, '22:01'))).toBe(0);
    await saveSettings('cutoffReminders', { slots: SETTINGS_DEFAULTS.cutoffReminders.slots });
    // Cap of 1: lunch goes, tea does not.
    await saveSettings('cutoffReminders', { maxPerDay: 1 });
    await runReminderSlot('lunch', istInstantMs(day, '13:01'));
    await runReminderSlot('tea', istInstantMs(day, '17:01'));
    const mine = evs('cutoff_reminder_sent', s.id).filter((e) => e.props.sent_at.startsWith(day));
    expect(mine.map((e) => e.props.slot)).toEqual(['lunch']);
    await saveSettings('cutoffReminders', { maxPerDay: 3 });
  });

  it('after 3 ignored days only the 8 PM reminder goes', async () => {
    const s = await shopper();
    const day = addDaysISO(todayISO(), 60);
    for (const back of [1, 2, 3])
      track(
        'cutoff_reminder_sent',
        { channel: 'push', slot: 'tea' },
        {
          customerId: s.id,
          at: new Date(istInstantMs(addDaysISO(day, -back), '17:00')).toISOString(),
        },
      );
    await runReminderSlot('tea', istInstantMs(day, '17:01'));
    await runReminderSlot('evening', istInstantMs(day, '20:01'));
    const today = evs('cutoff_reminder_sent', s.id).filter((e) => e.props.sent_at?.startsWith(day));
    expect(today.map((e) => e.props.slot)).toEqual(['evening']);
  });

  it('WhatsApp last call sends nothing without the template and the customer’s opt-in', async () => {
    await shopper();
    expect(await runWhatsappLastCall(istInstantMs(addDaysISO(todayISO(), 70), '20:31'))).toBe(0);
    expect(await runWhatsappLastCall(Date.now(), { force: true })).toBe(0);
  });
});

describe('reminder lift (row 23) and D3 / D4', () => {
  it('counts orders within 2 hours by slot, channel and community', () => {
    const day = addDaysISO(todayISO(), -30);
    const at = (t) => new Date(istInstantMs(day, t)).toISOString();
    track(
      'cutoff_reminder_sent',
      { channel: 'push', slot: 'lunch', community_id: 'c-lift' },
      {
        customerId: 'lift1',
        at: at('13:00'),
      },
    );
    track(
      'cutoff_reminder_sent',
      { channel: 'push', slot: 'lunch', community_id: 'c-lift' },
      {
        customerId: 'lift2',
        at: at('13:00'),
      },
    );
    const ctx = {
      sent: listEvents({ name: 'cutoff_reminder_sent' }),
      byCustomer: new Map([
        ['lift1', [{ at: istInstantMs(day, '14:00') }, { at: istInstantMs(day, '14:30') }]],
        ['lift2', [{ at: istInstantMs(day, '16:00') }]], // after the 2 hours
      ]),
    };
    const r = reminderLift({ from: day, to: day }, /** @type {any} */ (ctx));
    expect(r.bySlot.find((x) => x.slot === 'lunch')).toMatchObject({
      channel: 'push',
      reminded: 2,
      orderedHouseholds: 1,
      orders: 2,
      orderedPct: 50,
      ordersPerReminded: 1,
    });
    expect(r.byCommunity.find((x) => x.communityId === 'c-lift')).toMatchObject({
      reminded: 2,
      communityName: 'A removed community',
    });
  });

  it('D3: prompts that became an order for that morning ÷ prompts shown', () => {
    const day = addDaysISO(todayISO(), -20);
    const morning = addDaysISO(day, 1);
    const p = (cid) =>
      track(
        'tomorrow_basket_prompt_sent',
        { day: morning, channel: 'in_app', basket_value: 40000 },
        { customerId: cid, at: new Date(istInstantMs(day, '19:00')).toISOString() },
      );
    p('d3a');
    p('d3a'); // the same evening twice is one prompt
    p('d3b');
    createOrder({
      customerId: 'd3a',
      customerName: 'x',
      mobile: '9000000001',
      deliveryDate: morning,
      window: 'MORNING',
      lines: [[sellable()[0].id, 1]],
      createdAt: new Date(istInstantMs(day, '19:10')).toISOString(),
    });
    const r = tomorrowBasketConversion({ from: day, to: day });
    expect(r).toMatchObject({ prompts: 2, converted: 1, pct: 50 });
  });

  it('D4: households that used the second-order offer ÷ households shown it', () => {
    const day = addDaysISO(todayISO(), -25);
    const at = new Date(istInstantMs(day, '10:00')).toISOString();
    track('offer_reminder_shown', { surface: 'home', days_left: 5 }, { customerId: 'd4a', at });
    track('offer_reminder_shown', { surface: 'home', days_left: 5 }, { customerId: 'd4b', at });
    const o = createOrder({
      customerId: 'd4a',
      customerName: 'x',
      mobile: '9000000002',
      deliveryDate: day,
      window: 'MORNING',
      lines: [[sellable()[0].id, 1]],
    });
    putOpsSoft('orderAttr', o.id, {
      orderId: o.id,
      customerId: 'd4a',
      discountType: 'LAUNCH_SECOND',
    });
    expect(secondOfferConversion({ from: day, to: day })).toEqual({ shown: 2, used: 1, pct: 50 });
    expect(secondOfferStatus('d4b')).toBeNull();
  });

  it('the insights page carries the lift and both measures', async () => {
    const from = addDaysISO(todayISO(), -40);
    const r = await request(app).get(`${A}/insights?from=${from}&to=${todayISO()}`);
    expect(r.status).toBe(200);
    expect(r.body.routine.effect.lift.bySlot.length).toBeGreaterThan(0);
    expect(r.body.habit.tomorrowBasket).toHaveProperty('prompts');
    expect(r.body.habit.secondOffer).toHaveProperty('shown');
  });
});
