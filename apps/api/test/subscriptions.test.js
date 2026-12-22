/**
 * Microgreens subscriptions — the customer HTTP surface (routes/subscriptions.js). The date rules
 * themselves are proven in subscription-math.test.js; here we check the endpoints, ownership, and
 * that a default enrollment (first box 10 days out) can be skipped and cancelled with a refund.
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

describe('subscription plans (M1, M2)', () => {
  it('lists the four packs with sizes, greens and the medicine line', async () => {
    const token = await login('9700001001');
    const r = await request(app).get('/api/v1/subscriptions/plans').set(auth(token));
    expect(r.status).toBe(200);
    expect(r.body.plans.map((p) => p.id)).toEqual([
      'daily-wellness', 'immunity-antioxidant', 'diabetic-wellness', 'ultimate-wellness',
    ]);
    const daily = r.body.plans[0];
    expect(daily.sizes.find((s) => s.key === 'single').pricePaise).toBe(120000);
    expect(daily.taxRatePct).toBe(0); // the blanket 18% must not apply (R14)
    expect(daily.greensProvisional).toBe(true); // owner input #1 still open
    expect(daily.medicineLine).toMatch(/warfarin/i);
    expect(daily.greens[0].names).toHaveProperty('te');
  });

  it('404s an unknown pack', async () => {
    const token = await login('9700001002');
    const r = await request(app).get('/api/v1/subscriptions/plans/not-a-pack').set(auth(token));
    expect(r.status).toBe(404);
  });

  it('refuses an anonymous caller', async () => {
    const r = await request(app).get('/api/v1/subscriptions/plans');
    expect(r.status).toBe(401);
  });
});

describe('enroll and manage (M5–M8)', () => {
  it('enrolls, schedules four boxes, and lists them under mine', async () => {
    const token = await login('9700001010');
    const e = await request(app).post('/api/v1/subscriptions').set(auth(token))
      .send({ planId: 'daily-wellness', sizeKey: 'couple' });
    expect(e.status).toBe(201);
    expect(e.body.subscription.status).toBe('Active');
    expect(e.body.subscription.boxes).toHaveLength(4);
    expect(e.body.subscription.boxesLeft).toBe(4);
    expect(e.body.subscription.pricePaise).toBe(240000);

    const mine = await request(app).get('/api/v1/subscriptions/mine').set(auth(token));
    expect(mine.body.subscriptions).toHaveLength(1);
    expect(mine.body.subscriptions[0].id).toBe(e.body.subscription.id);
  });

  it('rejects a bad size', async () => {
    const token = await login('9700001011');
    const e = await request(app).post('/api/v1/subscriptions').set(auth(token))
      .send({ planId: 'daily-wellness', sizeKey: 'huge' });
    expect(e.status).toBe(422);
  });

  it('skips a later box (outside the notice window) and moves it to the end', async () => {
    const token = await login('9700001012');
    const e = await request(app).post('/api/v1/subscriptions').set(auth(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single' });
    const id = e.body.subscription.id;
    const lastBefore = e.body.subscription.boxes[3].deliveryDate;

    const s = await request(app).patch(`/api/v1/subscriptions/${id}`).set(auth(token))
      .send({ action: 'skip', boxNumber: 3 });
    expect(s.status).toBe(200);
    expect(s.body.subscription.skipsUsed).toBe(1);
    const moved = s.body.subscription.boxes.find((b) => b.boxNumber === 3);
    expect(moved.deliveryDate > lastBefore).toBe(true); // pushed past the old last box
    expect(s.body.subscription.boxesLeft).toBe(4); // not lost (R5)
  });

  it('pauses and resumes', async () => {
    const token = await login('9700001013');
    const e = await request(app).post('/api/v1/subscriptions').set(auth(token))
      .send({ planId: 'immunity-antioxidant', sizeKey: 'single' });
    const id = e.body.subscription.id;
    const p = await request(app).patch(`/api/v1/subscriptions/${id}`).set(auth(token)).send({ action: 'pause' });
    expect(p.body.subscription.status).toBe('Paused');
    const r = await request(app).patch(`/api/v1/subscriptions/${id}`).set(auth(token)).send({ action: 'resume' });
    expect(r.body.subscription.status).toBe('Active');
  });

  it('cancels and refunds the un-sown boxes to the wallet (R8)', async () => {
    const token = await login('9700001014');
    const e = await request(app).post('/api/v1/subscriptions').set(auth(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single' }); // 120000 → 30000/box
    const id = e.body.subscription.id;
    const d = await request(app).delete(`/api/v1/subscriptions/${id}`).set(auth(token));
    expect(d.status).toBe(200);
    expect(d.body.subscription.status).toBe('Cancelled');
    // Every box is ≥10 days out on a fresh enrollment, so all four refund at 30000 each.
    expect(d.body.refundPaise).toBe(120000);
    expect(d.body.delivering).toBe(0);
  });

  it("won't let one customer touch another's subscription", async () => {
    const a = await login('9700001015');
    const b = await login('9700001016');
    const e = await request(app).post('/api/v1/subscriptions').set(auth(a))
      .send({ planId: 'daily-wellness', sizeKey: 'single' });
    const id = e.body.subscription.id;
    const r = await request(app).delete(`/api/v1/subscriptions/${id}`).set(auth(b));
    expect(r.status).toBe(404);
  });

  it('records a first-box rating (M14)', async () => {
    const token = await login('9700001017');
    const e = await request(app).post('/api/v1/subscriptions').set(auth(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single' });
    const r = await request(app).post(`/api/v1/subscriptions/${e.body.subscription.id}/feedback`)
      .set(auth(token)).send({ rating: 'loved', comment: 'Lovely on curd rice' });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
  });
});
