/**
 * Rapture7 WP-6 — opening the meal planner to customers, behind the owner's switch and the
 * customer's own stored consent. Staff with AI access keep what they have.
 */
import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
async function customer() {
  const mobile = `93991${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
const setOpen = (on) =>
  request(app).put(`${A}/business/settings/planner`).send({ openToCustomers: on });
afterEach(() => setOpen(false));

describe('WP-6 planner for customers', () => {
  it('is closed to customers by default, with nothing to consent to', async () => {
    const t = await customer();
    const r = await request(app).get('/api/v1/access/resolve').set(auth(t));
    expect(r.body.planner).toEqual({ allowed: false, needsConsent: false });
    expect((await request(app).get('/api/v1/meals/household').set(auth(t))).status).toBe(403);
    const plan = await request(app).post('/api/v1/ai/plan').set(auth(t)).send({});
    expect(plan.status).toBe(403);
  });

  it('once opened, a customer must accept the consent first; withdrawing closes it again', async () => {
    expect((await setOpen(true)).status).toBe(200);
    const t = await customer();
    let r = await request(app).get('/api/v1/access/resolve').set(auth(t));
    expect(r.body.planner).toEqual({ allowed: false, needsConsent: true });
    expect((await request(app).get('/api/v1/meals/household').set(auth(t))).status).toBe(403);

    const yes = await request(app)
      .post('/api/v1/access/planner-consent')
      .set(auth(t))
      .send({ accept: true });
    expect(yes.body.planner).toEqual({ allowed: true, needsConsent: false });
    expect((await request(app).get('/api/v1/meals/household').set(auth(t))).status).toBe(200);

    const no = await request(app)
      .post('/api/v1/access/planner-consent')
      .set(auth(t))
      .send({ accept: false });
    expect(no.body.planner).toEqual({ allowed: false, needsConsent: true });
    expect((await request(app).get('/api/v1/meals/household').set(auth(t))).status).toBe(403);

    // Switching it off closes it even for someone who consented.
    await request(app).post('/api/v1/access/planner-consent').set(auth(t)).send({ accept: true });
    await setOpen(false);
    r = await request(app).get('/api/v1/access/resolve').set(auth(t));
    expect(r.body.planner).toEqual({ allowed: false, needsConsent: false });
    expect((await request(app).get('/api/v1/meals/household').set(auth(t))).status).toBe(403);
  });

  it('consent needs a signed-in customer and a yes/no', async () => {
    expect(
      (await request(app).post('/api/v1/access/planner-consent').send({ accept: true })).status,
    ).toBe(401);
    const t = await customer();
    const bad = await request(app).post('/api/v1/access/planner-consent').set(auth(t)).send({});
    expect(bad.status).toBe(422);
  });
});
