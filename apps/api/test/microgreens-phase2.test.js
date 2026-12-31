/**
 * Microgreens phase-2 operations: capacity + waitlist (R20) and the evening-before prompt (M10).
 *
 *  - Capacity: with the active cap reached, the plans endpoint reports capacity closed and enrol
 *    records the household on the waitlist instead of minting a payment intent; below the cap it
 *    behaves normally. The waitlist keeps one standing entry per household.
 *  - Evening-before prompt: a box due tomorrow is reminded exactly once; a box not due tomorrow is
 *    left alone. The add-on-no-minimum switch is reflected in the settings the prompt reads.
 *
 * Dates are controlled through createSubscription's startDate and an explicit `today`; customer
 * endpoints use a bearer token, admin endpoints need no header (SUPER_ADMIN granted in test).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const {
  _reset: resetAdmin,
  updateSettings,
  effectiveSettings,
} = await import('../src/microgreens-admin-store.js');
const {
  _reset: resetSubs,
  createSubscription,
  capacityState,
  listWaitlist,
  growerSowingList,
  growerHarvestList,
  labelData,
  addOnWindowOpen,
  recordFeedback,
  view,
} = await import('../src/subscription-store.js');
const { istInstantMs } = await import('../src/lib/dates.js');
const { remindTomorrowBoxes } = await import('../src/lib/subscription-cycle.js');
const { addDays, computeSchedule, weekdayOf, isDeliveryDay } = await import(
  '../src/lib/subscription-math.js'
);
const { listEvents } = await import('../src/lib/events.js');
const { createCoupon } = await import('../src/store.js');
const { hasRedeemed, validateCoupon } = await import('../src/customer-store.js');

beforeEach(() => {
  resetAdmin();
  resetSubs();
});

const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const today = () => new Date().toISOString().slice(0, 10);
/** An instant inside the evening-before send window (17:00–20:30 IST), so the clock gate lets it out. */
const eveningNow = () => istInstantMs(today(), '19:00');

async function login(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return { token: v.body.accessToken, cid: v.body.customer.id };
}

async function seedSub({ customerId = 'cust_fake', startDate, sizeKey = 'single' } = {}) {
  const r = await createSubscription({
    customerId,
    planId: 'daily-wellness',
    sizeKey,
    startDate,
  });
  return r.subscription;
}

describe('capacity & waitlist (R20)', () => {
  it('capacityState is open below the cap and full at it', async () => {
    updateSettings({ capActive: 1, capNewPerDay: 0 });
    expect(capacityState(today()).full).toBe(false);
    await seedSub({ startDate: today() }); // one active subscription
    const cap = capacityState(today());
    expect(cap.full).toBe(true);
    expect(cap.reason).toBe('ACTIVE_FULL');
  });

  it('the plans endpoint tells the app whether subscriptions are open', async () => {
    updateSettings({ capActive: 1, capNewPerDay: 0 });
    const { token } = await login('9800000081');
    const open = await request(app).get('/api/v1/subscriptions/plans').set(bearer(token));
    expect(open.body.capacity.open).toBe(true);
    await seedSub({ startDate: today() });
    const closed = await request(app).get('/api/v1/subscriptions/plans').set(bearer(token));
    expect(closed.body.capacity.open).toBe(false);
  });

  it('at capacity, enrol waitlists the household and takes no money', async () => {
    updateSettings({ capActive: 1, capNewPerDay: 0 });
    await seedSub({ startDate: today() }); // fills the single active slot
    const { token, cid } = await login('9800000082');
    const res = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'couple' });
    expect(res.status).toBe(200);
    expect(res.body.waitlisted).toBe(true);
    expect(res.body.paymentIntent).toBeUndefined();
    expect(listWaitlist().some((w) => w.customerId === cid)).toBe(true);
  });

  it('the waitlist keeps one standing entry per household', async () => {
    updateSettings({ capActive: 1, capNewPerDay: 0 });
    await seedSub({ startDate: today() });
    const { token } = await login('9800000083');
    await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single' });
    const second = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'family' });
    expect(second.body.waitlisted).toBe(true);
    expect(second.body.already).toBe(true);
    expect(listWaitlist()).toHaveLength(1);
  });

  it('below the cap, enrol mints a payment intent as usual', async () => {
    updateSettings({ capActive: 100, capNewPerDay: 0 });
    const { token } = await login('9800000084');
    const res = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single' });
    expect(res.status).toBe(201);
    expect(res.body.paymentIntent.paymentId).toMatch(/^pay_/);
  });
});

describe('evening-before prompt (M10)', () => {
  it('reminds a box due tomorrow exactly once', async () => {
    await seedSub({ startDate: addDays(today(), -9) }); // box 1 = today + 1 = tomorrow
    expect(remindTomorrowBoxes({ today: today(), now: eveningNow() }).reminded).toBe(1);
    expect(remindTomorrowBoxes({ today: today(), now: eveningNow() }).reminded).toBe(0);
  });

  it('leaves a box that is not due tomorrow', async () => {
    await seedSub({ startDate: today() }); // first box is 10 days out
    expect(remindTomorrowBoxes({ today: today(), now: eveningNow() }).reminded).toBe(0);
  });

  it('the add-on-no-minimum switch (M11/R15) is an editable setting, on by default', () => {
    expect(effectiveSettings().addOnNoMinimum).toBe(true);
    updateSettings({ addOnNoMinimum: false });
    expect(effectiveSettings().addOnNoMinimum).toBe(false);
  });
});

describe('non-delivery days (R3)', () => {
  it('a box that lands on a non-delivery weekday moves to the next day', () => {
    const start = '2026-03-02';
    const base = addDays(start, 10); // where box 1 would land with no off-days
    const sched = computeSchedule(start, { nonDeliveryWeekdays: [weekdayOf(base)] });
    expect(sched[0].deliveryDate).toBe(addDays(base, 1));
    expect(weekdayOf(sched[0].deliveryDate)).not.toBe(weekdayOf(base));
  });

  it('a box that lands on a non-delivery date (holiday) moves forward', () => {
    const start = '2026-03-02';
    const base = addDays(start, 10);
    const sched = computeSchedule(start, { nonDeliveryDates: [base] });
    expect(sched[0].deliveryDate).toBe(addDays(base, 1));
  });

  it('isDeliveryDay reflects both kinds of off-day', () => {
    expect(isDeliveryDay('2026-03-12', { nonDeliveryDates: ['2026-03-12'] })).toBe(false);
    expect(isDeliveryDay('2026-03-12', {})).toBe(true);
  });
});

describe('change-size price collection (R7)', () => {
  it('an upgrade is charged the difference first and only applied on capture', async () => {
    const { token, cid } = await login('9800000091');
    const sub = await seedSub({ customerId: cid, startDate: today(), sizeKey: 'single' });

    const up = await request(app)
      .patch(`/api/v1/subscriptions/${sub.id}`)
      .set(bearer(token))
      .send({ action: 'changeSize', sizeKey: 'family' });
    expect(up.status).toBe(201);
    expect(up.body.priceDiffPaise).toBeGreaterThan(0);
    expect(up.body.paymentIntent.paymentId).toMatch(/^pay_/);

    // Not applied yet — still the old size until the difference is captured.
    let mine = await request(app).get('/api/v1/subscriptions/mine').set(bearer(token));
    expect(mine.body.subscriptions[0].sizeKey).toBe('single');

    const cap = await request(app)
      .post('/api/v1/payments/verify')
      .set(bearer(token))
      .send({ paymentId: up.body.paymentIntent.paymentId, success: true });
    expect(cap.status).toBe(200);
    mine = await request(app).get('/api/v1/subscriptions/mine').set(bearer(token));
    expect(mine.body.subscriptions[0].sizeKey).toBe('family');
  });

  it('a downgrade applies at once and credits the difference to the wallet', async () => {
    const { token, cid } = await login('9800000092');
    const sub = await seedSub({ customerId: cid, startDate: today(), sizeKey: 'family' });

    const down = await request(app)
      .patch(`/api/v1/subscriptions/${sub.id}`)
      .set(bearer(token))
      .send({ action: 'changeSize', sizeKey: 'single' });
    expect(down.status).toBe(200);
    expect(down.body.subscription.sizeKey).toBe('single');
    expect(down.body.priceDiffPaise).toBeLessThan(0);

    const wallet = await request(app).get('/api/v1/wallet').set(bearer(token));
    expect(Number(wallet.body.balancePaise)).toBeGreaterThan(0);
  });

  it('a no-op change is free and applies immediately', async () => {
    const { token, cid } = await login('9800000093');
    const sub = await seedSub({ customerId: cid, startDate: today(), sizeKey: 'couple' });
    const same = await request(app)
      .patch(`/api/v1/subscriptions/${sub.id}`)
      .set(bearer(token))
      .send({ action: 'changeSize', sizeKey: 'couple' });
    expect(same.status).toBe(200);
    expect(same.body.priceDiffPaise).toBe(0);
  });
});

describe('subscription payment failed (M20)', () => {
  it('records an event when the household walks away from an enrolment payment', async () => {
    const { token } = await login('9800000094');
    const enrol = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single' });
    const pid = enrol.body.paymentIntent.paymentId;
    const fail = await request(app)
      .post('/api/v1/payments/verify')
      .set(bearer(token))
      .send({ paymentId: pid, success: false });
    expect(fail.body.status).toBe('FAILED');
    expect(listEvents({ name: 'subscription_payment_failed' }).length).toBeGreaterThan(0);
  });
});

describe('subscription-only coupons (R16)', () => {
  it('a subscription coupon comes off the first month and is redeemed on capture', async () => {
    createCoupon({
      code: 'MGSUB10',
      type: 'PERCENT',
      valueBp: 1000, // 10% off
      appliesTo: 'SUBSCRIPTION',
      minOrderPaise: 0,
    });
    const { token, cid } = await login('9800000101');
    const enrol = (body) =>
      request(app).post('/api/v1/subscriptions').set(bearer(token)).send(body);

    const full = Number(
      (await enrol({ planId: 'daily-wellness', sizeKey: 'single' })).body.paymentIntent.amountPaise,
    );
    const withCoupon = await enrol({
      planId: 'daily-wellness',
      sizeKey: 'single',
      couponCode: 'MGSUB10',
    });
    expect(withCoupon.status).toBe(201);
    expect(Number(withCoupon.body.paymentIntent.amountPaise)).toBe(full - Math.round(full * 0.1));

    const cap = await request(app)
      .post('/api/v1/payments/verify')
      .set(bearer(token))
      .send({ paymentId: withCoupon.body.paymentIntent.paymentId, success: true });
    expect(cap.status).toBe(200);
    expect(hasRedeemed(cid, 'MGSUB10')).toBe(true);

    // One per household: a second enrolment with the same code is refused.
    const again = await enrol({
      planId: 'daily-wellness',
      sizeKey: 'single',
      couponCode: 'MGSUB10',
    });
    expect(again.status).toBe(409);
    expect(again.body.error?.code || again.body.code).toBe('COUPON_ALREADY_USED');
  });

  it('a cart/launch coupon is refused on a subscription, and a sub coupon is refused in the cart', async () => {
    createCoupon({ code: 'CARTONLY', type: 'FLAT', valuePaise: 5000, minOrderPaise: 0 }); // ORDER
    createCoupon({
      code: 'MGSUBX',
      type: 'FLAT',
      valuePaise: 5000,
      appliesTo: 'SUBSCRIPTION',
      minOrderPaise: 0,
    });
    const { token, cid } = await login('9800000102');
    const r = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single', couponCode: 'CARTONLY' });
    expect(r.status).toBe(422);
    expect(r.body.error?.code || r.body.code).toBe('COUPON_WRONG_SCOPE');
    // The basket evaluates with the default ORDER scope, so a subscription code is out of scope there.
    expect(validateCoupon(cid, 'MGSUBX', 100000).error?.code).toBe('COUPON_WRONG_SCOPE');
  });

  it('a full-price coupon is refused gracefully (no free month via coupon yet)', async () => {
    createCoupon({
      code: 'MGFREE',
      type: 'PERCENT',
      valueBp: 10000, // 100%
      appliesTo: 'SUBSCRIPTION',
      minOrderPaise: 0,
    });
    const { token } = await login('9800000103');
    const r = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single', couponCode: 'MGFREE' });
    expect(r.status).toBe(422);
    expect(r.body.error?.code || r.body.code).toBe('COUPON_FREE_UNSUPPORTED');
  });

  it('the coupon list shows cart codes by default and subscription codes only under scope=SUBSCRIPTION', async () => {
    createCoupon({ code: 'CARTLIST', type: 'FLAT', valuePaise: 5000, minOrderPaise: 0 }); // ORDER
    createCoupon({
      code: 'SUBLIST',
      type: 'PERCENT',
      valueBp: 1000,
      appliesTo: 'SUBSCRIPTION',
      minOrderPaise: 0,
    });
    const { token } = await login('9800000104');
    const codes = (r) => (r.body.coupons || []).map((c) => c.code);
    const order = await request(app).get('/api/v1/coupons').set(bearer(token));
    const sub = await request(app).get('/api/v1/coupons?scope=SUBSCRIPTION').set(bearer(token));
    expect(codes(order)).toContain('CARTLIST');
    expect(codes(order)).not.toContain('SUBLIST');
    expect(codes(sub)).toContain('SUBLIST');
    expect(codes(sub)).not.toContain('CARTLIST');
  });
});

describe('first-box check (M14)', () => {
  it('records a two-tap rating and the customer view exposes it', async () => {
    const sub = await seedSub({ customerId: 'cust_rate' });
    expect(view(sub).feedback).toBeNull();
    const ok = recordFeedback(sub.id, 'cust_rate', { rating: 'loved' });
    expect(ok.error).toBeUndefined();
    expect(view(sub).feedback).toMatchObject({ rating: 'loved' });
    expect(typeof view(sub).feedback.at).toBe('string');
  });

  it('refuses a rating that is neither loved nor not_great', async () => {
    const sub = await seedSub({ customerId: 'cust_rate2' });
    expect(recordFeedback(sub.id, 'cust_rate2', { rating: 'meh' }).error?.code).toBe('BAD_RATING');
  });
});

describe('add-on no-minimum on a delivery day (M11/R15)', () => {
  const noon = () => istInstantMs(today(), '12:00');
  it('opens when a box is delivered today, before the 9 PM cut-off', async () => {
    await seedSub({ customerId: 'cust_addon1', startDate: addDays(today(), -10) }); // box 1 = today
    expect(addOnWindowOpen('cust_addon1', { today: today(), now: noon() })).toBe(true);
  });

  it('shuts after the 9 PM cut-off', async () => {
    await seedSub({ customerId: 'cust_addon2', startDate: addDays(today(), -10) });
    const late = istInstantMs(today(), '22:00');
    expect(addOnWindowOpen('cust_addon2', { today: today(), now: late })).toBe(false);
  });

  it('shuts with no box delivered today', async () => {
    await seedSub({ customerId: 'cust_addon3', startDate: today() }); // first box is 10 days out
    expect(addOnWindowOpen('cust_addon3', { today: today(), now: noon() })).toBe(false);
  });

  it('shuts when the admin switch is off', async () => {
    await seedSub({ customerId: 'cust_addon4', startDate: addDays(today(), -10) });
    updateSettings({ addOnNoMinimum: false });
    expect(addOnWindowOpen('cust_addon4', { today: today(), now: noon() })).toBe(false);
  });
});

describe('grower / ops lists (M16–M18)', () => {
  it('the sowing list has the boxes to sow today (delivery growDays out)', async () => {
    await seedSub({ startDate: addDays(today(), -2) }); // box 1 delivers in 8 days (= growDays)
    const rows = growerSowingList(today());
    expect(rows.length).toBe(1);
    expect(rows[0].deliveryDate).toBe(addDays(today(), 8));
    expect(typeof rows[0].gramsTotal).toBe('number');
  });

  it('the harvest/pack list has tomorrow’s boxes with pack & size, and no household PII', async () => {
    await seedSub({ startDate: addDays(today(), -9) }); // box 1 delivers tomorrow
    const rows = growerHarvestList();
    expect(rows.length).toBe(1);
    expect(rows[0]).toHaveProperty('packName');
    expect(rows[0]).toHaveProperty('sizeLabel');
    expect(rows[0]).not.toHaveProperty('customerId');
    expect(rows[0]).not.toHaveProperty('mobile');
  });

  it('label data carries a harvest and a use-by date', async () => {
    await seedSub({ startDate: addDays(today(), -9) });
    const labels = labelData();
    expect(labels.length).toBe(1);
    expect(labels[0].useBy).toBe(addDays(labels[0].harvestDate, 7));
  });
});
