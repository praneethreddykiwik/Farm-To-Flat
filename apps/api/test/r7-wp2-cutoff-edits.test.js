/**
 * Rapture7 WP-2 — one delivery promise: everything about an order closes at the window's cut-off.
 *   - Before the cut-off: remove an item or lower a quantity; cancel outright for free.
 *   - After it: nothing can be removed; cancelling becomes a request an operator answers.
 *   - Money: COD lowers what is due at the door; card-paid orders are told to cancel and reorder.
 *   - The minimum basket still holds.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings, getOrder, getCommunity, constants } = await import(
  '../src/store.js'
);
const { cutoffMsFor } = await import('../src/lib/windows.js');
const { projectOrderRemoval } = await import('../src/store.js');

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 900000 }));
afterEach(() => vi.useRealTimers());

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
async function signIn(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
async function shopper() {
  const mobile = `93772${String(++seq).padStart(5, '0')}`;
  const token = await signIn(mobile);
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${900 + seq}`, floor: '9' });
  return { token, mobile, addressId: a.body.address.id };
}
/** A COD order comfortably above the minimum, with at least two different products. */
async function bigOrder(s) {
  const { body: cat } = await request(app).get(`${A}/products`);
  const avail = cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE');
  const min = Number(constants().minOrderValuePaise || 0);
  let n = 0;
  for (const p of avail) {
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(s.token))
      .send({ productId: p.id, quantity: Number(p.increment) * 4 });
    n += 1;
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    if (n >= 3 && Number(cart.body.cart.subtotalPaise) > min * 2) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${s.addressId}`)
    .set(auth(s.token));
  const win = w.body.windows.find((x) => x.isOpen);
  const o = await request(app).post('/api/v1/orders').set(auth(s.token)).send({
    addressId: s.addressId,
    deliveryDate: win.date,
    window: win.window,
    paymentMethod: 'COD',
  });
  if (!o.body.order) throw new Error(`order not placed: ${JSON.stringify(o.body)}`);
  return o.body.order;
}
/**
 * Move the clock to a minute past the order's cut-off. Late at night the first open slot can be
 * two days out, past the life of the sign-in, so the shopper signs in again at the new time.
 */
const pastCutoff = async (o, s) => {
  const full = getOrder(o.id);
  const ms = cutoffMsFor(getCommunity(full.address.communityId), full.deliveryDate, full.window);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(ms + 60_000);
  s.token = await signIn(s.mobile);
};

describe('WP-2 cut-off edits', () => {
  it('before the cut-off a COD order can lose an item, and the door amount goes down', async () => {
    const s = await shopper();
    const o = await bigOrder(s);
    expect(o).toMatchObject({ canCancel: true, canRemoveItems: true, canAddItems: true });
    expect(o.editableUntil).toBeTruthy();
    const line = o.items[0];
    const r = await request(app)
      .post(`/api/v1/orders/${o.id}/remove-items`)
      .set(auth(s.token))
      .send({ items: [{ productId: line.productId, quantity: 0 }] });
    expect(r.status).toBe(200);
    expect(Number(r.body.removedPaise)).toBeGreaterThan(0);
    expect(r.body.refundedPaise).toBe('0');
    expect(Number(r.body.order.totalPaise)).toBe(
      Number(o.totalPaise) - Number(r.body.removedPaise),
    );
    expect(r.body.order.items.some((l) => l.productId === line.productId)).toBe(false);
    expect(getOrder(o.id).removals).toHaveLength(1);
  });

  it('lowering a quantity keeps the price it was bought at', () => {
    const order = {
      items: [{ productId: 'p1', quantity: '2.000', lineTotalPaise: 4000, lineCostPaise: 2000 }],
      totalPaise: 4000,
      couponDiscountPaise: 0,
      deliveryChargePaise: 0,
    };
    const proj = projectOrderRemoval(order, [{ productId: 'p1', quantity: 0.5 }]);
    expect(proj.items[0]).toMatchObject({
      quantity: '0.500',
      lineTotalPaise: 1000,
      lineCostPaise: 500,
    });
    expect(proj.removed[0]).toMatchObject({ quantity: '1.500', lineTotalPaise: 3000 });
  });

  it('cannot empty the order or drop below the minimum — cancelling is the way', async () => {
    const s = await shopper();
    const o = await bigOrder(s);
    const all = o.items.map((l) => ({ productId: l.productId, quantity: 0 }));
    const r = await request(app)
      .post(`/api/v1/orders/${o.id}/remove-items`)
      .set(auth(s.token))
      .send({ items: all });
    expect(r.status).toBe(422);
    expect(['WOULD_EMPTY', 'BELOW_MINIMUM']).toContain(r.body.error.code);
  });

  it('after the cut-off nothing can be removed and cancelling becomes a request', async () => {
    const s = await shopper();
    const o = await bigOrder(s);
    await pastCutoff(o, s);
    const view = await request(app).get(`/api/v1/orders/${o.id}`).set(auth(s.token));
    expect(view.body.order).toMatchObject({
      canCancel: false,
      canRequestCancel: true,
      canRemoveItems: false,
      canAddItems: false,
    });
    const r = await request(app)
      .post(`/api/v1/orders/${o.id}/remove-items`)
      .set(auth(s.token))
      .send({ items: [{ productId: o.items[0].productId, quantity: 0 }] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ORDER_CUTOFF_PASSED');
    const c = await request(app).post(`/api/v1/orders/${o.id}/cancel`).set(auth(s.token)).send({});
    expect(c.body).toMatchObject({ cancelled: false, requested: true });
    expect(getOrder(o.id).status).toBe('CONFIRMED');
  });

  it('before the cut-off cancelling is outright', async () => {
    const s = await shopper();
    const o = await bigOrder(s);
    const c = await request(app).post(`/api/v1/orders/${o.id}/cancel`).set(auth(s.token)).send({});
    expect(c.body).toMatchObject({ cancelled: true });
  });

  it('a card-paid order is told to cancel and reorder instead of a part refund', async () => {
    const s = await shopper();
    const o = await bigOrder(s);
    // Pretend it was paid online: same order, PREPAID with nothing from the wallet.
    const { patchOrder } = await import('../src/store.js');
    patchOrder(o.id, (ord) => {
      ord.paymentMethod = 'PREPAID';
      ord.walletAppliedPaise = 0;
    });
    const r = await request(app)
      .post(`/api/v1/orders/${o.id}/remove-items`)
      .set(auth(s.token))
      .send({ items: [{ productId: o.items[0].productId, quantity: 0 }] });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('CANCEL_AND_REORDER');
  });
});

describe('WP-2 one promise for every community', () => {
  it('sets every community to order by 9 PM, 7–11 every day, in one call', async () => {
    const r = await request(app).post(`${A}/communities/apply-standard`).send({});
    expect(r.status).toBe(200);
    expect(r.body.changed).toBeGreaterThan(0);
    for (const c of r.body.communities) {
      expect(c.deliveryDays).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(c.windows).toHaveLength(1);
      expect(c.windows[0]).toMatchObject({ cutoff: '21:00', start: '07:00', end: '11:00' });
    }
    const bad = await request(app).post(`${A}/communities/apply-standard`).send({ cutoff: '9pm' });
    expect(bad.status).toBe(422);
  });
});
