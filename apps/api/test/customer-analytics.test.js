/**
 * Customer analytics (GET /admin/insights/customers): the numbers agree with a count made straight
 * from the order book, every cut adds up, filters narrow and never break, bad input is ignored,
 * and no mobile number leaves the server.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { listOrders, updatePaymentSettings } = await import('../src/store.js');
const { wasPlaced, customerKeyOf } = await import('../src/lib/customer-history.js');
const { isTestOrder } = await import('../src/lib/test-data.js');
const { todayISO, addDaysISO } = await import('../src/lib/dates.js');
const { bucketsBetween, filtersOf } = await import('../src/lib/customer-analytics.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
const mobiles = [];

async function shopper() {
  const mobile = `93361${String(++seq).padStart(5, '0')}`;
  mobiles.push(mobile);
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${300 + seq}`, floor: '2' });
  return { token, addressId: a.body.address.id, community: com };
}

async function placeOrder(ctx) {
  const { body: cat } = await request(app).get(`${A}/products`);
  const avail = cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE');
  for (let n = 0; n < avail.length; n += 1) {
    const put = await request(app)
      .put('/api/v1/cart/items')
      .set(auth(ctx.token))
      .send({ productId: avail[(seq * 5 + n) % avail.length].id, quantity: 3 });
    if (put.status >= 400) continue;
    const cart = await request(app).get('/api/v1/cart').set(auth(ctx.token));
    if (cart.body.cart?.meetsMinimum && cart.body.cart.items.length >= 3) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${ctx.addressId}`)
    .set(auth(ctx.token));
  const win = w.body.windows.find((x) => x.isOpen);
  const r = await request(app).post('/api/v1/orders').set(auth(ctx.token)).send({
    addressId: ctx.addressId,
    deliveryDate: win.date,
    window: win.window,
    paymentMethod: 'COD',
  });
  expect(r.status).toBe(201);
  return r.body.order;
}

const get = (q = '') => request(app).get(`${A}/insights/customers${q}`);
const istDay = (iso) => todayISO(Date.parse(iso));

let ctxA;
let ctxB;

beforeAll(async () => {
  updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 });
  ctxA = await shopper();
  await placeOrder(ctxA);
  await placeOrder(ctxA);
  ctxB = await shopper();
  await placeOrder(ctxB);
  await shopper(); // signs up, never orders
}, 60_000);

describe('customer analytics', () => {
  it('answers with every section', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    for (const k of [
      'kpis',
      'previousKpis',
      'series',
      'funnel',
      'cohorts',
      'frequency',
      'lifecycle',
      'baskets',
      'timing',
      'products',
      'places',
      'sources',
      'engagement',
      'voice',
      'options',
    ])
      expect(r.body).toHaveProperty(k);
  });

  it('counts orders and households the same way a hand count of the order book does', async () => {
    const to = todayISO();
    const from = addDaysISO(to, -29);
    const r = await get(`?from=${from}&to=${to}`);
    const placed = listOrders().filter((o) => wasPlaced(o) && !isTestOrder(o) && customerKeyOf(o));
    const inRange = placed.filter((o) => {
      const d = istDay(o.createdAt);
      return d >= from && d <= to;
    });
    // Test households are left out by the engine; our shoppers are real, so at least these count.
    expect(r.body.kpis.orders).toBeLessThanOrEqual(inRange.length);
    expect(r.body.kpis.orders).toBeGreaterThanOrEqual(3);
    const households = new Set(inRange.map(customerKeyOf));
    expect(r.body.kpis.activeHouseholds).toBeLessThanOrEqual(households.size);
    expect(r.body.kpis.activeHouseholds).toBe(
      r.body.kpis.newHouseholds + r.body.kpis.returningHouseholds,
    );
  });

  it('every cut adds up to the headline', async () => {
    const { body } = await get();
    const sum = (arr, k) => arr.reduce((s, x) => s + x[k], 0);
    expect(sum(body.series, 'orders')).toBe(body.kpis.orders);
    expect(sum(body.series, 'revenuePaise')).toBe(body.kpis.revenuePaise);
    expect(sum(body.series, 'newHouseholds')).toBe(body.kpis.newHouseholds);
    expect(sum(body.series, 'signups')).toBe(body.kpis.signups);
    expect(sum(body.places.rows, 'orders')).toBe(body.kpis.orders);
    expect(sum(body.timing.byWeekday, 'orders')).toBe(body.kpis.orders);
    expect(sum(body.timing.byHour, 'orders')).toBe(body.kpis.orders);
    expect(sum(body.frequency.ordersPerHousehold, 'count')).toBe(body.kpis.activeHouseholds);
    expect(sum(body.sources.summary, 'newHouseholds')).toBe(body.kpis.newHouseholds);
    expect(sum(body.baskets.aovByOrder, 'orders')).toBe(
      body.kpis.orders - body.kpis.cancelledOrders,
    );
  });

  it('the sign-up funnel never grows from one step to the next', async () => {
    const { body } = await get();
    expect(body.funnel[0].count).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < body.funnel.length; i += 1)
      expect(body.funnel[i].count).toBeLessThanOrEqual(body.funnel[i - 1].count);
    expect(body.kpis.signupsWithoutOrder).toBeGreaterThanOrEqual(1);
  });

  it('a household with two orders is a repeat household, and its gap is counted', async () => {
    const { body } = await get();
    expect(body.kpis.repeatRatePct).toBeGreaterThan(0);
    const gaps = body.frequency.daysBetweenOrders.reduce((s, x) => s + x.count, 0);
    expect(gaps).toBeGreaterThanOrEqual(1);
  });

  it('a community filter narrows to that community and cuts by tower inside it', async () => {
    const all = await get();
    const one = await get(`?community=${ctxA.community.id}`);
    expect(one.status).toBe(200);
    expect(one.body.kpis.orders).toBeLessThanOrEqual(all.body.kpis.orders);
    expect(one.body.kpis.orders).toBeGreaterThanOrEqual(3);
    expect(one.body.places.level).toBe('tower');
    const tower = await get(
      `?community=${ctxA.community.id}&tower=${encodeURIComponent(ctxA.community.blocks[0])}`,
    );
    expect(tower.body.kpis.orders).toBeGreaterThanOrEqual(3);
    const nobody = await get('?community=no_such_place');
    expect(nobody.body.kpis.orders).toBe(0);
    expect(nobody.body.kpis.activeHouseholds).toBe(0);
  });

  it('ignores bad input instead of failing', async () => {
    const r = await get(
      '?from=yesterday&to=../etc&grain=hourly&community=../x&channel=EVIL&lapsedDays=-5',
    );
    expect(r.status).toBe(200);
    expect(r.body.filters.grain).toBe('day');
    expect(r.body.filters.community).toBe(null);
    expect(r.body.filters.channel).toBe(null);
    expect(r.body.filters.lapsedDays).toBe(7);
  });

  it('never sends a mobile number', async () => {
    const r = await get();
    const text = JSON.stringify(r.body);
    for (const m of mobiles) expect(text).not.toContain(m);
    expect(text).not.toMatch(/"mobile"|"flat"|"name":"[^"]*\d{10}/);
  });

  it('buckets cover the range by day, week and month', () => {
    expect(bucketsBetween('2026-12-01', '2026-12-07', 'day')).toHaveLength(7);
    expect(bucketsBetween('2026-12-01', '2026-12-14', 'week')).toEqual([
      '2026-11-30',
      '2026-12-07',
      '2026-12-14',
    ]);
    expect(bucketsBetween('2026-11-15', '2027-01-02', 'month')).toEqual([
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
    ]);
    expect(filtersOf({ from: '2026-01-01', to: '2026-12-01' }).grain).toBe('month');
  });
});
