/**
 * Basket-breaker report (App Build List item 37): a basket that became an order counts as ordered,
 * one that did not counts as abandoned with its last value and the products left in it, a checkout
 * visit with no order is counted, and the report carries no personal data.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings } = await import('../src/store.js');
const { todayISO } = await import('../src/lib/dates.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;

async function shopper() {
  const mobile = `93471${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `B${700 + seq}`, floor: '3' });
  return { mobile, token, addressId: a.body.address.id };
}

const event = (s, name, props) =>
  request(app).post('/api/v1/events').set(auth(s.token)).send({ name, props });

async function products() {
  const { body } = await request(app).get(`${A}/products`);
  return body.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE');
}

async function order(s) {
  for (const p of (await products()).slice(0, 12)) {
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(s.token))
      .send({ productId: p.id, quantity: 3 });
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    if (cart.body.cart?.meetsMinimum && cart.body.cart.items.length >= 3) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${s.addressId}`)
    .set(auth(s.token));
  const win = w.body.windows.find((x) => x.isOpen);
  return request(app).post('/api/v1/orders').set(auth(s.token)).send({
    addressId: s.addressId,
    deliveryDate: win.date,
    window: win.window,
    paymentMethod: 'COD',
  });
}

beforeAll(() => {
  updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 });
});

describe('basket breakers', () => {
  it('counts ordered and abandoned baskets, what was left behind and checkout visits', async () => {
    const today = todayISO();
    const before = (await request(app).get(`${A}/insights/baskets?from=${today}&to=${today}`)).body;
    const [p1, p2] = await products();

    const buyer = await shopper();
    expect(
      (await event(buyer, 'cart_updated', { product_id: p1.id, quantity: 2, cart_value: 9000 }))
        .status,
    ).toBe(202);
    expect((await order(buyer)).status).toBe(201);

    const leaver = await shopper();
    await event(leaver, 'cart_updated', { product_id: p1.id, quantity: 1, cart_value: 4000 });
    await event(leaver, 'cart_updated', { product_id: p2.id, quantity: 2, cart_value: 12500 });
    await event(leaver, 'cart_updated', { product_id: p1.id, quantity: 0, cart_value: 8500 });
    await event(leaver, 'checkout_started', {
      cart_value: 8500,
      below_minimum: true,
      items_count: 1,
    });

    const r = await request(app).get(`${A}/insights/baskets?from=${today}&to=${today}`);
    expect(r.status).toBe(200);
    const b = r.body;
    expect(b.started - before.started).toBe(2);
    expect(b.ordered - before.ordered).toBe(1);
    expect(b.abandoned - before.abandoned).toBe(1);
    expect(Number(b.abandonedValuePaise) - Number(before.abandonedValuePaise)).toBe(8500);
    expect(b.checkoutNoOrder - before.checkoutNoOrder).toBe(1);
    expect(b.checkoutBelowMinimum - before.checkoutBelowMinimum).toBe(1);
    // The product taken back out is not "left behind"; the one still in the basket is.
    const left = Object.fromEntries(b.leftBehind.map((x) => [x.productId, x.baskets]));
    const was = Object.fromEntries(before.leftBehind.map((x) => [x.productId, x.baskets]));
    expect((left[p2.id] || 0) - (was[p2.id] || 0)).toBe(1);
    expect((left[p1.id] || 0) - (was[p1.id] || 0)).toBe(0);
    expect(b.medianMinutesToOrder).toBeGreaterThanOrEqual(0);
    expect(b.abandonedByHour.reduce((s, n) => s + n, 0)).toBe(b.abandoned);
    // Aggregates only: no customer's number in the answer.
    expect(JSON.stringify(b)).not.toContain(leaver.mobile);
    expect(JSON.stringify(b)).not.toContain(buyer.mobile);
  });

  it('an empty range reports zeros, not errors', async () => {
    const r = await request(app).get(`${A}/insights/baskets?from=2020-01-01&to=2020-01-02`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ started: 0, ordered: 0, abandoned: 0, abandonedPct: 0 });
    expect(r.body.medianMinutesToOrder).toBeNull();
    expect(r.body.averageVisitsBeforeOrder).toBeNull();
  });
});
