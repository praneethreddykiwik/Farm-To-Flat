/**
 * The microgreens delivery + renewal engine (M13, M9/R12).
 *
 *  - Box → order: a box due today becomes a prepaid ₹0 delivery order (the month was paid upfront),
 *    linked to the box, which moves to "On its way"; running the cycle again creates nothing; a
 *    future box is left alone; delivering the order marks the box Delivered on the tracker.
 *  - Renewal: a subscription in its window reports renewable and is reminded once; one-tap renew
 *    mints a payment intent and, on capture, EXTENDS the same subscription with next month's boxes
 *    (never a second record), idempotently; left un-renewed past the grace window, it lapses.
 *
 * Dates are controlled through createSubscription's startDate and an explicit `today`, so the tests
 * never depend on the real clock. Admin endpoints need no header in test (SUPER_ADMIN is granted);
 * customer endpoints use a bearer token.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { _reset: resetAdmin } = await import('../src/microgreens-admin-store.js');
const {
  _reset: resetSubs,
  createSubscription,
  getById,
  renewalStatus,
  renewSubscription,
  markLapsed,
  markBoxDeliveredByOrder,
} = await import('../src/subscription-store.js');
const { generateDueBoxOrders, runRenewals, remindTomorrowBoxes } = await import(
  '../src/lib/subscription-cycle.js'
);
const { addDays } = await import('../src/lib/subscription-math.js');
const { istInstantMs, todayISO } = await import('../src/lib/dates.js');
const { addNotification } = await import('../src/customer-store.js');
const { getOrder } = await import('../src/store.js');

beforeEach(() => {
  resetAdmin();
  resetSubs();
});

const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const today = () => new Date().toISOString().slice(0, 10);
/** An instant inside the renewal send window (09:00–11:00 IST), so the clock gate lets a nudge out. */
const morningNow = () => istInstantMs(today(), '09:30');
/** An instant inside the evening-before send window (17:00–20:30 IST). */
const eveningNow = () => istInstantMs(today(), '19:00');
/** An IST clock instant on today's IST date — used when matching against feed timestamps (the cap). */
const istToday = () => todayISO(Date.now());

async function login(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return { token: v.body.accessToken, cid: v.body.customer.id };
}

/** A subscription with a chosen startDate, owned by a (optionally real) customer. */
async function seedSub({ customerId = 'cust_fake', startDate, sizeKey = 'single' } = {}) {
  const r = await createSubscription({
    customerId,
    planId: 'daily-wellness',
    sizeKey,
    startDate,
  });
  return r.subscription;
}

describe('box → delivery order (M13)', () => {
  it('turns a box due today into one prepaid ₹0 order, linked, out for delivery', async () => {
    const sub = await seedSub({ startDate: addDays(today(), -10) }); // box 1 = today
    const res = await generateDueBoxOrders({ today: today() });
    expect(res.created).toBe(1);

    const order = getOrder(res.orders[0]);
    expect(order.subscriptionId).toBe(sub.id);
    expect(order.boxNumber).toBe(1);
    expect(order.totalPaise).toBe(0); // prepaid upfront — nothing to collect
    expect(order.gatewayAmountPaise).toBe(0);
    expect(order.paymentMethod).toBe('PREPAID');
    expect(order.items).toHaveLength(1);
    expect(order.items[0].custom).toBe(true); // a non-catalogue line
    expect(order.items[0].productId).toBe(null);

    const box1 = getById(sub.id).boxes.find((b) => b.boxNumber === 1);
    expect(box1.orderId).toBe(order.id);
    expect(box1.stage).toBe('OnWay');
  });

  it('is idempotent — a second run creates no second order', async () => {
    await seedSub({ startDate: addDays(today(), -10) });
    expect((await generateDueBoxOrders({ today: today() })).created).toBe(1);
    expect((await generateDueBoxOrders({ today: today() })).created).toBe(0);
  });

  it('leaves a box that is not yet due', async () => {
    await seedSub({ startDate: today() }); // first box is leadDays (10) out
    expect((await generateDueBoxOrders({ today: today() })).created).toBe(0);
  });

  it('marks the box Delivered when its order is delivered', async () => {
    const sub = await seedSub({ startDate: addDays(today(), -10) });
    const res = await generateDueBoxOrders({ today: today() });
    markBoxDeliveredByOrder(getOrder(res.orders[0]));
    const box1 = getById(sub.id).boxes.find((b) => b.boxNumber === 1);
    expect(box1.stage).toBe('Delivered');
  });

  it('POST /admin/microgreens/cycle/run generates due boxes, idempotently', async () => {
    await seedSub({ startDate: addDays(today(), -10) });
    const run1 = await request(app).post('/api/v1/admin/microgreens/cycle/run');
    expect(run1.status).toBe(200);
    expect(run1.body.created).toBe(1);
    const run2 = await request(app).post('/api/v1/admin/microgreens/cycle/run');
    expect(run2.body.created).toBe(0);
  });
});

describe('renewal & lapse (M9 / R12)', () => {
  it('a fresh subscription is not yet renewable', async () => {
    const sub = await seedSub({ startDate: today() });
    expect(renewalStatus(getById(sub.id), today()).phase).toBe('none');
  });

  it('reports renewable once inside the renewal window', async () => {
    const sub = await seedSub({ startDate: addDays(today(), -40) }); // last box ~ today-9
    const st = renewalStatus(getById(sub.id), today());
    expect(['due', 'overdue']).toContain(st.phase);
  });

  it('sends a renewal reminder once, then dedupes', async () => {
    await seedSub({ startDate: addDays(today(), -40) });
    expect(runRenewals({ today: today(), now: morningNow() }).reminded).toBe(1);
    expect(runRenewals({ today: today(), now: morningNow() }).reminded).toBe(0);
  });

  it('renewSubscription extends the same subscription with four more boxes', async () => {
    const sub = await seedSub({ startDate: addDays(today(), -40) });
    const before = getById(sub.id).boxes.length;
    const r = await renewSubscription(sub.id, { paidPaise: 120000, today: today() });
    expect(r.subscription.boxes.length).toBe(before + 4);
    expect(r.subscription.status).toBe('Active');
    expect(r.subscription.renewCount).toBe(1);
    // the new boxes are grown fresh (never scheduled in the past)
    const added = r.subscription.boxes.slice(before);
    for (const b of added) expect(b.deliveryDate > today()).toBe(true);
  });

  it('lapses a subscription not renewed within the grace window', async () => {
    const sub = await seedSub({ startDate: addDays(today(), -60) }); // every box well past
    const gen = await generateDueBoxOrders({ today: today() });
    for (const oid of gen.orders) markBoxDeliveredByOrder(getOrder(oid)); // nothing left pending
    const res = runRenewals({ today: today(), now: morningNow() });
    expect(res.lapsed).toBe(1);
    expect(getById(sub.id).status).toBe('Lapsed');
  });

  it('markLapsed is idempotent', async () => {
    const sub = await seedSub({ startDate: addDays(today(), -60) });
    markLapsed(sub.id);
    const again = markLapsed(sub.id);
    expect(again.already).toBe(true);
  });

  it('one-tap renew → pay extends the same subscription, not a new one', async () => {
    const { token, cid } = await login('9800000073');
    const sub = await seedSub({ customerId: cid, startDate: addDays(today(), -40) });

    const renew = await request(app)
      .post(`/api/v1/subscriptions/${sub.id}/renew`)
      .set(bearer(token))
      .send({});
    expect(renew.status).toBe(201);
    expect(renew.body.paymentIntent.paymentId).toMatch(/^pay_/);

    const pid = renew.body.paymentIntent.paymentId;
    const cap = await request(app)
      .post('/api/v1/payments/verify')
      .set(bearer(token))
      .send({ paymentId: pid, success: true });
    expect(cap.status).toBe(200);

    const mine = await request(app).get('/api/v1/subscriptions/mine').set(bearer(token));
    expect(mine.body.subscriptions).toHaveLength(1); // extended, not duplicated
    expect(mine.body.subscriptions[0].boxes).toHaveLength(8);
    expect(mine.body.subscriptions[0].status).toBe('Active');

    // a replayed capture never adds a second month
    await request(app)
      .post('/api/v1/payments/verify')
      .set(bearer(token))
      .send({ paymentId: pid, success: true });
    const mine2 = await request(app).get('/api/v1/subscriptions/mine').set(bearer(token));
    expect(mine2.body.subscriptions[0].boxes).toHaveLength(8);
  });

  it('refuses to renew before the window opens', async () => {
    const { token, cid } = await login('9800000074');
    const sub = await seedSub({ customerId: cid, startDate: today() }); // boxes all future
    const renew = await request(app)
      .post(`/api/v1/subscriptions/${sub.id}/renew`)
      .set(bearer(token))
      .send({});
    expect(renew.status).toBe(409);
  });
});

describe('send windows, quiet hours & daily cap (R26 / M10)', () => {
  it('holds the evening-before prompt at the midnight tick, then sends it once in the evening', async () => {
    const { cid } = await login('9800000093'); // a fresh household, so the daily cap starts empty
    await seedSub({ customerId: cid, startDate: addDays(today(), -9) }); // box 1 = tomorrow
    // 00:30 IST — the tick that first rolls over to "tomorrow". It must NOT send and must NOT consume
    // the per-box dedupe (the original bug burned the only attempt here).
    expect(
      remindTomorrowBoxes({ today: today(), now: istInstantMs(today(), '00:30') }).reminded,
    ).toBe(0);
    // Still pending, so the evening window delivers it — exactly once.
    expect(remindTomorrowBoxes({ today: today(), now: eveningNow() }).reminded).toBe(1);
    expect(remindTomorrowBoxes({ today: today(), now: eveningNow() }).reminded).toBe(0);
  });

  it('holds the renewal reminder through the night and afternoon, then sends it mid-morning', async () => {
    const { cid } = await login('9800000094'); // a fresh household, so the daily cap starts empty
    await seedSub({ customerId: cid, startDate: addDays(today(), -40) }); // inside the renewal window
    // 02:00 IST (quiet hours) and 15:00 IST (outside the morning window) both hold it, unconsumed.
    expect(runRenewals({ today: today(), now: istInstantMs(today(), '02:00') }).reminded).toBe(0);
    expect(runRenewals({ today: today(), now: istInstantMs(today(), '15:00') }).reminded).toBe(0);
    // The mid-morning tick then delivers it once.
    expect(runRenewals({ today: today(), now: morningNow() }).reminded).toBe(1);
    expect(runRenewals({ today: today(), now: morningNow() }).reminded).toBe(0);
  });

  it('a forced run (admin "run now") sends outside the window — but never in quiet hours', async () => {
    const { cid } = await login('9800000095'); // a fresh household, so the daily cap starts empty
    await seedSub({ customerId: cid, startDate: addDays(today(), -40) });
    // 23:00 IST is inside R26 quiet hours: even a forced manual run holds, nothing consumed.
    expect(
      runRenewals({ today: today(), now: istInstantMs(today(), '23:00'), enforceWindow: false })
        .reminded,
    ).toBe(0);
    // 15:00 IST is a civil hour outside the window: the forced run delivers it (recovery path).
    expect(
      runRenewals({ today: today(), now: istInstantMs(today(), '15:00'), enforceWindow: false })
        .reminded,
    ).toBe(1);
  });

  it('sends while the household is under the daily cap (R26)', async () => {
    const { cid } = await login('9800000091');
    // Two subscription notifications already today — still under the limit of three.
    addNotification(cid, { type: 'SUBSCRIPTION_STARTED', title: 'one' });
    addNotification(cid, { type: 'SUBSCRIPTION_UPDATED', title: 'two' });
    await seedSub({ customerId: cid, startDate: addDays(istToday(), -9) }); // box tomorrow
    expect(remindTomorrowBoxes({ today: istToday(), now: eveningNow() }).reminded).toBe(1);
  });

  it('holds a nudge once three subscription notifications have gone out today (R26)', async () => {
    const { cid } = await login('9800000092');
    // Three subscription notifications already today — the household is at the daily limit.
    for (const t of ['SUBSCRIPTION_STARTED', 'SUBSCRIPTION_RENEWAL_DUE', 'SUBSCRIPTION_RENEWED'])
      addNotification(cid, { type: t, title: t });
    await seedSub({ customerId: cid, startDate: addDays(istToday(), -9) }); // box tomorrow
    // In-window, but capped → held (not marked), so a later day under the cap can still reach them.
    expect(remindTomorrowBoxes({ today: istToday(), now: eveningNow() }).reminded).toBe(0);
  });
});
