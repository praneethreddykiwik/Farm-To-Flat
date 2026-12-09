/**
 * Rapture7 WP-15 — reports for the Friday score: capacity flag at 80% and the 27-order alert,
 * kilos for bunch/piece items, the habit report with streaks, filters and a tower cut, flats per
 * tower, and counter-session cost.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings } = await import('../src/store.js');
const { streakOf } = await import('../src/lib/habit.js');
const { kgOfLine, loadSettings } = await import('../src/lib/capacity.js');
const { getOps } = await import('../src/ops-store.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
async function shopper() {
  const mobile = `93997${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const com = (await request(app).get('/api/v1/communities')).body.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${700 + seq}`, floor: '7' });
  return { token, addressId: a.body.address.id, com };
}
async function order(ctx) {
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
  const r = await request(app)
    .post('/api/v1/orders')
    .set(auth(ctx.token))
    .send({
      addressId: ctx.addressId,
      deliveryDate: win.date,
      window: win.window,
      paymentMethod: 'COD',
    });
  expect(r.status).toBe(201);
  return r.body.order;
}

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 }));

describe('WP-15 capacity', () => {
  it('flags at 80% and counts bunches at their average weight', () => {
    const s = loadSettings();
    expect(s.flagPct).toBe(80);
    expect(s.ordersAlert).toBe(27);
    expect(kgOfLine({ quantity: '4' }, 'BUNCH', s.unitKg)).toBe(1);
    expect(kgOfLine({ quantity: '2.5' }, 'KG', s.unitKg)).toBe(2.5);
  });

  it('alerts staff once when a morning reaches the order threshold', async () => {
    await request(app).put(`${A}/business/settings/report`).send({ ordersAlertPerMorning: 1 });
    const o = await order(await shopper());
    await new Promise((r) => setTimeout(r, 50));
    expect(getOps('reminder', `load-${o.deliveryDate}`)).toBeTruthy();
    await request(app).put(`${A}/business/settings/report`).send({ ordersAlertPerMorning: 27 });
  });
});

describe('WP-15 habit report', () => {
  it('counts a streak back from this week or last week', () => {
    // Mondays: 30 Nov, 23 Nov, 16 Nov 2026; today Wed 9 Dec (week of 7 Dec).
    expect(streakOf(['2026-11-30', '2026-11-23', '2026-11-16'], '2026-12-09')).toBe(3);
    expect(streakOf(['2026-12-07', '2026-11-30'], '2026-12-09')).toBe(2);
    expect(streakOf(['2026-11-23'], '2026-12-09')).toBe(0);
  });

  it('returns the spread, towers, flats and both filters', async () => {
    const ctx = await shopper();
    await order(ctx);
    const f = await request(app)
      .put(`${A}/insights/flats/${ctx.com.id}`)
      .send({ flats: 400, towers: { [ctx.com.blocks[0]]: 80 } });
    expect(f.status).toBe(200);
    const r = await request(app).get(`${A}/insights/habit?from=2026-11-01&to=2027-01-31`);
    expect(r.status).toBe(200);
    expect(r.body.spread.map((b) => b.key)).toEqual(['1', '2', '3-4', '5-8', '9+']);
    const tower = r.body.towers.find(
      (t) => t.communityId === ctx.com.id && t.tower === ctx.com.blocks[0],
    );
    expect(tower.flats).toBe(80);
    expect(tower.shareOfFlatsPct).toBeGreaterThan(0);
    expect(r.body.communities.find((c) => c.id === ctx.com.id).flats).toBe(400);
    expect(r.body.list[0]).toEqual(
      expect.objectContaining({ timeline: expect.any(Array), streakWeeks: expect.any(Number) }),
    );
    const q = await request(app).get(
      `${A}/insights/habit?from=2026-11-01&to=2027-01-31&filter=quiet&noOrderDays=3`,
    );
    expect(q.body.noOrderDays).toBe(3);
    expect(q.body.list.every((h) => h.daysSinceLast >= 3)).toBe(true);
    const fns = await request(app).get(
      `${A}/insights/habit?from=2026-11-01&to=2027-01-31&filter=firstNoSecond`,
    );
    expect(fns.body.list.every((h) => h.firstButNoSecond)).toBe(true);
  });
});

describe('WP-15 counter sessions', () => {
  it('keeps a cost and reports cost per first order', async () => {
    const com = (await request(app).get('/api/v1/communities')).body.communities[0];
    const s = await request(app)
      .post(`${A}/growth/counter-sessions`)
      .send({
        communityId: com.id,
        date: '2026-12-09',
        start: '00:00',
        end: '23:59',
        costPaise: 150000,
      });
    expect(s.status).toBe(201);
    expect(s.body.session.costPaise).toBe('150000');
    const rep = await request(app).get(`${A}/report/weekly?date=2026-12-09`);
    const row = rep.body.assisted.rows.find((x) => x.id === s.body.session.id);
    expect(row).toEqual(
      expect.objectContaining({
        costPaise: '150000',
        deliveredFirstOrders: expect.any(Number),
        secondOrders: expect.any(Number),
      }),
    );
  });
});
