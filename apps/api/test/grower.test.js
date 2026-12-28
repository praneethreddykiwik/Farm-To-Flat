/**
 * The grower app's HTTP surface (routes/grower.js — M15–M18, R22/R23/R24).
 *
 * The whole feature is GATED on a grower number being configured: a normal customer, and even a
 * signed-in operator who is not a grower, gets 403 from every /grower route, and a number resolves
 * as a grower only once an admin has given it the GROWER role. Nothing the grower sees carries
 * household PII (acceptance #8): the tests assert the customer's own mobile never appears in any
 * grower response. Marking a box flows back to the household's tracker (acceptance #9), and a
 * flagged problem raises an admin alert (R24).
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
async function login(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
const addStaff = (body) => request(app).post('/api/v1/admin/access').send(body);
async function enrollAndPay(token, planId, sizeKey) {
  const e = await request(app).post('/api/v1/subscriptions').set(auth(token)).send({ planId, sizeKey });
  await request(app)
    .post('/api/v1/payments/verify')
    .set(auth(token))
    .send({ paymentId: e.body.paymentIntent.paymentId, success: true });
  const m = await request(app).get('/api/v1/subscriptions/mine').set(auth(token));
  return m.body.subscriptions[0];
}

describe('the gate (R22): nothing until a grower number is configured', () => {
  it('a normal customer is refused every grower route', async () => {
    const token = await login('9710000001');
    const r = await request(app).get('/api/v1/grower/home').set(auth(token));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('NOT_A_GROWER');
  });

  it('an anonymous caller is refused (requireAuth)', async () => {
    const r = await request(app).get('/api/v1/grower/home');
    expect(r.status).toBe(401);
  });

  it('an operator who is not a grower is still refused', async () => {
    await addStaff({ mobile: '9710000002', role: 'FULFILMENT', name: 'Driver' });
    const token = await login('9710000002');
    const r = await request(app).get('/api/v1/grower/home').set(auth(token));
    expect(r.status).toBe(403);
  });
});

describe('a configured grower (M15)', () => {
  const GROWER = '9710000010';
  const CUSTOMER = '9710009999';

  it('resolves as a grower with only the grower section', async () => {
    const add = await addStaff({ mobile: GROWER, role: 'GROWER', name: 'Sunny' });
    expect(add.status).toBe(201);
    expect(add.body.staff.packs).toBeNull(); // one grower at launch → every pack
    const token = await login(GROWER);
    const resolve = await request(app).get('/api/v1/access/resolve').set(auth(token));
    expect(resolve.body).toMatchObject({ isStaff: true, role: 'GROWER' });
    expect(resolve.body.sections).toEqual(['grower']);
  });

  it('home is live and PII-free, and shows a new subscription with its sow + delivery dates (#7/#8)', async () => {
    const cust = await login(CUSTOMER);
    const sub = await enrollAndPay(cust, 'daily-wellness', 'couple');
    expect(sub.id).toBeTruthy();

    const token = await login(GROWER);
    const home = await request(app).get('/api/v1/grower/home').set(auth(token));
    expect(home.status).toBe(200);
    expect(home.body.configured).toBe(true);
    const mine = home.body.newSubscriptions.find((s) => s.subscriptionId === sub.id);
    expect(mine).toBeTruthy();
    expect(mine.packName).toBeTruthy();
    expect(mine.sowDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(mine.deliveryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // Acceptance #8: no household number anywhere in the grower's view.
    expect(JSON.stringify(home.body)).not.toContain(CUSTOMER);
  });

  it('deliveries list the next 14 days, PII-free', async () => {
    const token = await login(GROWER);
    const r = await request(app).get('/api/v1/grower/deliveries').set(auth(token));
    expect(r.status).toBe(200);
    expect(Array.isArray(r.body.rows)).toBe(true);
    for (const row of r.body.rows) {
      expect(row).not.toHaveProperty('customerName');
      expect(row).not.toHaveProperty('customerMobile');
    }
    expect(JSON.stringify(r.body)).not.toContain(CUSTOMER);
  });

  it('sowing + harvest lists carry the R23 deadline, greens and the R18/R19 gaps', async () => {
    const token = await login(GROWER);
    const sow = await request(app).get('/api/v1/grower/sowing').set(auth(token));
    expect(sow.status).toBe(200);
    expect(sow.body.deadline).toBe('12:00');
    expect(typeof sow.body.overdue).toBe('boolean');
    const harvest = await request(app).get('/api/v1/grower/harvest').set(auth(token));
    expect(harvest.body.deadline).toBe('21:00');
    // Rows (when any) carry greens and the honest gaps; never an invented gram-per-green figure.
    for (const row of [...sow.body.rows, ...harvest.body.rows]) {
      expect(row.gramsPerGreenAvailable).toBe(false);
      expect(Array.isArray(row.greens)).toBe(true);
    }
  });

  it('labels (M18) are PII-free with pack, grams, harvest + use-by and the code', async () => {
    const token = await login(GROWER);
    const r = await request(app).get('/api/v1/grower/labels').set(auth(token));
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain(CUSTOMER);
    for (const l of r.body.rows) {
      expect(l).toHaveProperty('packName');
      expect(l).toHaveProperty('useBy');
      expect(l).not.toHaveProperty('customerName');
    }
  });
});

describe('box actions (M15 / acceptance #9, R24)', () => {
  const GROWER = '9710000020';
  const CUSTOMER = '9710008888';

  it('marks a box Sown, and the household tracker reflects it', async () => {
    await addStaff({ mobile: GROWER, role: 'GROWER', name: 'Sunny' });
    const cust = await login(CUSTOMER);
    const sub = await enrollAndPay(cust, 'daily-wellness', 'single');
    const token = await login(GROWER);

    // Find a Scheduled box from the grower's deliveries.
    const deliveries = await request(app).get('/api/v1/grower/deliveries').set(auth(token));
    const box = deliveries.body.rows.find((b) => b.subscriptionId === sub.id);
    expect(box).toBeTruthy();

    const mark = await request(app)
      .post(`/api/v1/grower/boxes/${box.subscriptionId}/${box.boxId}/stage`)
      .set(auth(token))
      .send({ stage: 'Sown' });
    expect(mark.status).toBe(200);
    expect(mark.body.box.stage).toBe('Sown');

    // Acceptance #9: the household's own subscription view shows the box as Sown. The customer view
    // keys boxes by boxNumber (it does not expose internal ids), so match on that.
    const mine = await request(app).get('/api/v1/subscriptions/mine').set(auth(cust));
    const theBox = mine.body.subscriptions[0].boxes.find((b) => b.boxNumber === box.boxNumber);
    expect(theBox.stage).toBe('Sown');
  });

  it('flags a problem and raises an admin alert (R24), without moving the box or money', async () => {
    const cust = await login(CUSTOMER);
    const sub = (await request(app).get('/api/v1/subscriptions/mine').set(auth(cust))).body
      .subscriptions[0];
    const token = await login(GROWER);
    const deliveries = await request(app).get('/api/v1/grower/deliveries').set(auth(token));
    const box = deliveries.body.rows.find((b) => b.subscriptionId === sub.id);

    const flag = await request(app)
      .post(`/api/v1/grower/boxes/${box.subscriptionId}/${box.boxId}/problem`)
      .set(auth(token))
      .send({ note: 'tray failed' });
    expect(flag.status).toBe(200);

    const alerts = await request(app).get('/api/v1/admin/alerts');
    const mine = alerts.body.alerts?.find(
      (a) => a.type === 'GROWER_PROBLEM' && a.data?.boxId === box.boxId,
    );
    expect(mine).toBeTruthy();
    // The admin alert must not leak the household number either.
    expect(JSON.stringify(mine)).not.toContain(CUSTOMER);
  });
});

describe('pack assignment restricts a grower (R22)', () => {
  it('a grower scoped to one pack cannot mark another pack’s box', async () => {
    await addStaff({ mobile: '9710000030', role: 'GROWER', name: 'Daily only', packs: ['daily-wellness'] });
    const cust = await login('9710007777');
    const sub = await enrollAndPay(cust, 'immunity-antioxidant', 'single');
    const token = await login('9710000030');

    // The immunity subscription is not in this grower's deliveries…
    const deliveries = await request(app).get('/api/v1/grower/deliveries').set(auth(token));
    expect(deliveries.body.rows.some((b) => b.subscriptionId === sub.id)).toBe(false);

    // …and marking its box directly is refused.
    const boxId = sub.boxes[0].id;
    const mark = await request(app)
      .post(`/api/v1/grower/boxes/${sub.id}/${boxId}/stage`)
      .set(auth(token))
      .send({ stage: 'Sown' });
    expect(mark.status).toBe(403);
    expect(mark.body.error.code).toBe('NOT_YOUR_PACK');
  });
});
