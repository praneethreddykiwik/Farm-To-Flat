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
} = await import('../src/subscription-store.js');
const { remindTomorrowBoxes } = await import('../src/lib/subscription-cycle.js');
const { addDays } = await import('../src/lib/subscription-math.js');

beforeEach(() => {
  resetAdmin();
  resetSubs();
});

const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const today = () => new Date().toISOString().slice(0, 10);

async function login(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return { token: v.body.accessToken, cid: v.body.customer.id };
}

async function seedSub({ customerId = 'cust_fake', startDate } = {}) {
  const r = await createSubscription({
    customerId,
    planId: 'daily-wellness',
    sizeKey: 'single',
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
    expect(remindTomorrowBoxes({ today: today() }).reminded).toBe(1);
    expect(remindTomorrowBoxes({ today: today() }).reminded).toBe(0);
  });

  it('leaves a box that is not due tomorrow', async () => {
    await seedSub({ startDate: today() }); // first box is 10 days out
    expect(remindTomorrowBoxes({ today: today() }).reminded).toBe(0);
  });

  it('the add-on-no-minimum switch (M11/R15) is an editable setting, on by default', () => {
    expect(effectiveSettings().addOnNoMinimum).toBe(true);
    updateSettings({ addOnNoMinimum: false });
    expect(effectiveSettings().addOnNoMinimum).toBe(false);
  });
});
