/**
 * Rapture7 WP-11 — where households come from.
 *   - Promoter credit is verified only on that promoter's counter day, in that community;
 *     otherwise it still counts, marked unverified.
 *   - The founding cohort: the first 50 households, reported as cohort 0.
 *   - "An Instagram or Facebook ad" is a source answer, also added to a list saved before it existed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings } = await import('../src/store.js');
const { getOps, getSettings, saveSettings } = await import('../src/ops-store.js');
const { foundingHouseholds } = await import('../src/lib/founding.js');
const { todayISO } = await import('../src/lib/dates.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
let community;
async function shopper() {
  const mobile = `93885${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({
      communityId: community.id,
      block: community.blocks[0],
      flat: `${700 + seq}`,
      floor: '7',
    });
  return { token, addressId: a.body.address.id };
}
async function order(ctx, code, heardFrom = 'COUNTER') {
  const { body: cat } = await request(app).get(`${A}/products`);
  for (const p of cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE')) {
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(ctx.token))
      .send({ productId: p.id, quantity: 3 });
    if ((await request(app).get('/api/v1/cart').set(auth(ctx.token))).body.cart?.meetsMinimum)
      break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${ctx.addressId}`)
    .set(auth(ctx.token));
  const win = w.body.windows.find((x) => x.isOpen);
  return request(app).post('/api/v1/orders').set(auth(ctx.token)).send({
    addressId: ctx.addressId,
    deliveryDate: win.date,
    window: win.window,
    paymentMethod: 'COD',
    heardFrom,
    code,
  });
}
const make = (code) =>
  request(app)
    .post(`${A}/growth/promoters`)
    .send({ code, name: 'Test', stall: 'Gate 2', mobile: '9876501234', communityId: community.id });
const session = (communityId, codes) =>
  request(app)
    .post(`${A}/growth/counter-sessions`)
    .send({ communityId, date: todayISO(), start: '07:00', end: '10:00', promoterCodes: codes });
const row = async (code) =>
  (await request(app).get(`${A}/growth/promoters`)).body.promoters.find((p) => p.code === code);

beforeAll(async () => {
  await updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 });
  community = (await request(app).get('/api/v1/communities')).body.communities[0];
});

describe('WP-11 where households come from', () => {
  it('verifies promoter credit only on their counter day, in that community', async () => {
    const all = (await request(app).get('/api/v1/communities')).body.communities;
    const elsewhere = all.find((c) => c.id !== community.id);
    for (const c of ['PVOK1', 'PVNONE', 'PVAWAY']) expect((await make(c)).status).toBe(201);
    expect((await session(community.id, ['PVOK1'])).status).toBe(201);
    expect((await session(elsewhere.id, ['PVAWAY'])).status).toBe(201);
    for (const c of ['PVOK1', 'PVNONE', 'PVAWAY'])
      expect((await order(await shopper(), c)).status).toBe(201);

    expect(await row('PVOK1')).toMatchObject({ firstOrders: 1, unverifiedFirstOrders: 0 });
    expect(await row('PVNONE')).toMatchObject({ firstOrders: 1, unverifiedFirstOrders: 1 });
    expect(await row('PVAWAY')).toMatchObject({ firstOrders: 1, unverifiedFirstOrders: 1 });
    const ins = await request(app).get(`${A}/insights`);
    const p = ins.body.acquisition.byPromoter.find((x) => x.code === 'PVOK1');
    expect(p).toMatchObject({ verifiedFirstOrders: 1, unverifiedFirstOrders: 0 });
  });

  it('numbers the first 50 households and reports them as cohort 0', async () => {
    const f = foundingHouseholds();
    expect(f.size).toBeGreaterThan(0);
    expect(f.size).toBeLessThanOrEqual(50);
    expect([...f.values()].sort((a, b) => a - b)[0]).toBe(1);
    expect(foundingHouseholds(2).size).toBeLessThanOrEqual(2);
    const ins = await request(app).get(`${A}/insights`);
    expect(ins.body.repeat.founding).toMatchObject({ cohort: 0, size: 50, households: f.size });
    expect(ins.body.habit.tomorrowBasket.byCohort).toBeTruthy();
  });

  it('offers "An Instagram or Facebook ad", also on a list saved before it existed', async () => {
    const keys = () => getSettings('sourceQuestion').options.map((o) => o.key);
    expect(keys()).toContain('SOCIAL_AD');
    const old = getSettings('sourceQuestion').options.filter((o) => o.key !== 'SOCIAL_AD');
    await saveSettings('sourceQuestion', { options: old });
    expect(keys().indexOf('SOCIAL_AD')).toBe(keys().indexOf('OTHER') - 1);
    // Saved again in the admin without it: the admin's list stands.
    const put = await request(app)
      .put(`${A}/business/settings/sourceQuestion`)
      .send({ options: old.map(({ key, label, enabled }) => ({ key, label, enabled })) });
    expect(put.status).toBe(200);
    expect(keys()).not.toContain('SOCIAL_AD');
    await saveSettings('sourceQuestion', { socialAdOffered: false, options: old });
    const ctx = await shopper();
    expect((await order(ctx, undefined, 'SOCIAL_AD')).status).toBe(201);
    const me = await request(app).get('/api/v1/me').set(auth(ctx.token));
    expect(getOps('attribution', me.body.customer.id)?.heardFrom).toBe('SOCIAL_AD');
  });
});
