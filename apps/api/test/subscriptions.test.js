/**
 * Microgreens subscriptions — the customer HTTP surface (routes/subscriptions.js). The date rules
 * themselves are proven in subscription-math.test.js; here we check the endpoints, ownership, and
 * the payment flow: enrol mints a payment intent and creates NOTHING until the gateway payment is
 * captured (/payments/verify), the capture is idempotent, an abandoned payment creates nothing, and
 * a cancel refunds the un-sown boxes to the wallet.
 *
 * Razorpay is not configured under NODE_ENV=test, so `{ paymentId, success: true }` captures with no
 * signature — the same leg the app's PaymentSimulator drives, and what the native sheet reaches in
 * production once real keys are set.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');

async function login(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });

const enroll = (token, planId, sizeKey) =>
  request(app).post('/api/v1/subscriptions').set(auth(token)).send({ planId, sizeKey });
const verify = (token, paymentId, success = true) =>
  request(app).post('/api/v1/payments/verify').set(auth(token)).send({ paymentId, success });
const mine = (token) => request(app).get('/api/v1/subscriptions/mine').set(auth(token));
const walletPaise = async (token) =>
  Number((await request(app).get('/api/v1/wallet').set(auth(token))).body.balancePaise);

// Enrol then pay — the normal path that ends with one active subscription.
async function enrollAndPay(token, planId, sizeKey) {
  const e = await enroll(token, planId, sizeKey);
  await verify(token, e.body.paymentIntent.paymentId, true);
  const m = await mine(token);
  return { enroll: e, sub: m.body.subscriptions[0] };
}

describe('subscription plans (M1, M2)', () => {
  it('lists the four packs with sizes, greens and the medicine line', async () => {
    const token = await login('9700001001');
    const r = await request(app).get('/api/v1/subscriptions/plans').set(auth(token));
    expect(r.status).toBe(200);
    expect(r.body.plans.map((p) => p.id)).toEqual([
      'daily-wellness',
      'immunity-antioxidant',
      'diabetic-wellness',
      'ultimate-wellness',
    ]);
    const daily = r.body.plans[0];
    expect(daily.sizes.find((s) => s.key === 'single').pricePaise).toBe(120000);
    expect(daily.taxRatePct).toBe(0); // the blanket 18% must not apply (R14)
    expect(daily.greensProvisional).toBe(false); // greens confirmed by the owner 24 Dec 2026
    expect(daily.medicineLine).toMatch(/warfarin/i);
    expect(daily.greens[0].names).toHaveProperty('te');
  });

  it('404s an unknown pack', async () => {
    const token = await login('9700001002');
    const r = await request(app).get('/api/v1/subscriptions/plans/not-a-pack').set(auth(token));
    expect(r.status).toBe(404);
  });

  it('previews the delivery schedule so Review can state the dates before payment (M5)', async () => {
    const token = await login('9700001003');
    const r = await request(app).get('/api/v1/subscriptions/plans/daily-wellness').set(auth(token));
    expect(r.status).toBe(200);
    const s = r.body.plan.schedule;
    expect(s).toBeTruthy();
    expect(s.dates).toHaveLength(s.boxes); // one date per box in the month (4 by default)
    expect(s.firstDate).toBe(s.dates[0]);
    expect(s.dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))).toBe(true);
    // weekly cadence: each box is cadenceDays after the one before (before any non-delivery shift).
    const day = (iso) => Math.round(new Date(iso).getTime() / 86400000);
    expect(day(s.dates[1]) - day(s.dates[0])).toBeGreaterThanOrEqual(s.cadenceDays);
  });

  it('refuses an anonymous caller', async () => {
    const r = await request(app).get('/api/v1/subscriptions/plans');
    expect(r.status).toBe(401);
  });
});

describe('enroll takes payment first (M5, M6, R1, R11)', () => {
  it('mints a payment intent and creates no subscription until it is captured', async () => {
    const token = await login('9700001010');
    const e = await enroll(token, 'daily-wellness', 'couple');
    expect(e.status).toBe(201);
    expect(e.body.subscription).toBeUndefined(); // nothing created yet
    expect(e.body.paymentIntent.paymentId).toMatch(/^pay_/);
    expect(Number(e.body.paymentIntent.amountPaise)).toBe(240000); // one month, upfront

    // Before paying, the customer has no subscription.
    expect((await mine(token)).body.subscriptions).toHaveLength(0);

    const v = await verify(token, e.body.paymentIntent.paymentId, true);
    expect(v.status).toBe(200);
    expect(v.body.status).toBe('CAPTURED');

    const m = await mine(token);
    expect(m.body.subscriptions).toHaveLength(1);
    const sub = m.body.subscriptions[0];
    expect(sub.status).toBe('Active');
    expect(sub.boxes).toHaveLength(4);
    expect(sub.boxesLeft).toBe(4);
    expect(sub.pricePaise).toBe(240000);
  });

  it('rejects a bad size before taking any payment', async () => {
    const token = await login('9700001011');
    const e = await enroll(token, 'daily-wellness', 'huge');
    expect(e.status).toBe(422);
    expect(e.body.paymentIntent).toBeUndefined();
  });

  it('creates nothing when the payment is abandoned (success:false)', async () => {
    const token = await login('9700001018');
    const e = await enroll(token, 'daily-wellness', 'single');
    const v = await verify(token, e.body.paymentIntent.paymentId, false);
    expect(v.body.status).toBe('FAILED');
    expect((await mine(token)).body.subscriptions).toHaveLength(0);
  });

  it('is idempotent: a second verify never makes a second subscription', async () => {
    const token = await login('9700001019');
    const e = await enroll(token, 'daily-wellness', 'single');
    const pid = e.body.paymentIntent.paymentId;
    await verify(token, pid, true);
    const again = await verify(token, pid, true);
    expect(again.status).toBe(200);
    expect(again.body.status).toBe('CAPTURED');
    expect((await mine(token)).body.subscriptions).toHaveLength(1);
  });
});

describe('manage a paid subscription (M7, M8)', () => {
  it('skips a later box (outside the notice window) and moves it to the end', async () => {
    const token = await login('9700001012');
    const { sub } = await enrollAndPay(token, 'daily-wellness', 'single');
    const id = sub.id;
    const lastBefore = sub.boxes[3].deliveryDate;

    const s = await request(app)
      .patch(`/api/v1/subscriptions/${id}`)
      .set(auth(token))
      .send({ action: 'skip', boxNumber: 3 });
    expect(s.status).toBe(200);
    expect(s.body.subscription.skipsUsed).toBe(1);
    const moved = s.body.subscription.boxes.find((b) => b.boxNumber === 3);
    expect(moved.deliveryDate > lastBefore).toBe(true); // pushed past the old last box
    expect(s.body.subscription.boxesLeft).toBe(4); // not lost (R5)
  });

  it('pauses and resumes', async () => {
    const token = await login('9700001013');
    const { sub } = await enrollAndPay(token, 'immunity-antioxidant', 'single');
    const id = sub.id;
    const p = await request(app)
      .patch(`/api/v1/subscriptions/${id}`)
      .set(auth(token))
      .send({ action: 'pause' });
    expect(p.body.subscription.status).toBe('Paused');
    const r = await request(app)
      .patch(`/api/v1/subscriptions/${id}`)
      .set(auth(token))
      .send({ action: 'resume' });
    expect(r.body.subscription.status).toBe('Active');
  });

  it('cancels and refunds the un-sown boxes to the wallet (R8)', async () => {
    const token = await login('9700001014');
    const before = await walletPaise(token);
    const { sub } = await enrollAndPay(token, 'daily-wellness', 'single'); // 120000 → 30000/box
    const d = await request(app).delete(`/api/v1/subscriptions/${sub.id}`).set(auth(token));
    expect(d.status).toBe(200);
    expect(d.body.subscription.status).toBe('Cancelled');
    // Every box is ≥10 days out on a fresh enrollment, so all four refund at 30000 each.
    expect(d.body.refundPaise).toBe(120000);
    expect(d.body.delivering).toBe(0);
    // The refund actually reaches the wallet now (it used to be computed and dropped).
    expect(await walletPaise(token)).toBe(before + 120000);
  });

  it('a second cancel does not credit the wallet twice', async () => {
    const token = await login('9700001020');
    const { sub } = await enrollAndPay(token, 'daily-wellness', 'single');
    await request(app).delete(`/api/v1/subscriptions/${sub.id}`).set(auth(token));
    const afterOne = await walletPaise(token);
    const second = await request(app).delete(`/api/v1/subscriptions/${sub.id}`).set(auth(token));
    expect(second.status).toBe(409); // already ended
    expect(await walletPaise(token)).toBe(afterOne);
  });

  it("won't let one customer touch another's subscription", async () => {
    const a = await login('9700001015');
    const b = await login('9700001016');
    const { sub } = await enrollAndPay(a, 'daily-wellness', 'single');
    const r = await request(app).delete(`/api/v1/subscriptions/${sub.id}`).set(auth(b));
    expect(r.status).toBe(404);
  });

  it('records a first-box rating (M14)', async () => {
    const token = await login('9700001017');
    const { sub } = await enrollAndPay(token, 'daily-wellness', 'single');
    const r = await request(app)
      .post(`/api/v1/subscriptions/${sub.id}/feedback`)
      .set(auth(token))
      .send({ rating: 'loved', comment: 'Lovely on curd rice' });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });
});
