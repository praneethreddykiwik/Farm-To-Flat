/**
 * Rapture7 WP-3 — door, complaints.
 *   - Checkout: "Hand it to me / Leave at the door". A cash order cannot be left at a door.
 *   - At the door: for a left-at-door order the photo is the proof, not the customer's code.
 *   - Complaints: a window set in Admin (3 hours by default) from delivery.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { getOrder, patchOrder, completeDelivery, updatePaymentSettings } = await import(
  '../src/store.js'
);
const { orderCustomer } = await import('../src/serialize.js');
const { COPY } = await import('../src/lib/notify.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 900000 }));
afterEach(async () => {
  await request(app).put(`${A}/business/settings/complaints`).send({ windowHours: 3 });
  await request(app).put(`${A}/business/settings/handover`).send({ doorEnabled: true });
});

async function shopperWithBasket() {
  const mobile = `93881${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${700 + seq}`, floor: '7' });
  const { body: cat } = await request(app).get(`${A}/products`);
  const avail = cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE');
  for (const p of avail) {
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(token))
      .send({ productId: p.id, quantity: Number(p.increment) * 4 });
    const cart = await request(app).get('/api/v1/cart').set(auth(token));
    if (cart.body.cart?.meetsMinimum) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${a.body.address.id}`)
    .set(auth(token));
  const slot = w.body.windows.find((x) => x.isOpen);
  return { token, addressId: a.body.address.id, slot };
}
const place = (s, extra) =>
  request(app)
    .post('/api/v1/orders')
    .set(auth(s.token))
    .send({ addressId: s.addressId, deliveryDate: s.slot.date, window: s.slot.window, ...extra });

async function paidDoorOrder() {
  const s = await shopperWithBasket();
  const r = await place(s, { handover: 'DOOR' });
  expect(r.status).toBe(201);
  if (r.body.paymentIntent)
    await request(app)
      .post('/api/v1/payments/verify')
      .set(auth(s.token))
      .send({ paymentId: r.body.paymentIntent.paymentId, success: true });
  const id = r.body.order.id;
  await request(app).patch(`${A}/orders/${id}/status`).send({ status: 'PACKING' });
  await request(app).patch(`${A}/orders/${id}/status`).send({ status: 'OUT_FOR_DELIVERY' });
  return { ...s, id };
}

describe('WP-3 hand it to me / leave at the door', () => {
  it('a cash order cannot be left at the door', async () => {
    const s = await shopperWithBasket();
    const r = await place(s, { handover: 'DOOR', paymentMethod: 'COD' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('DOOR_NEEDS_PAYMENT');
  });

  it('the choice can be switched off in Admin', async () => {
    await request(app).put(`${A}/business/settings/handover`).send({ doorEnabled: false });
    const s = await shopperWithBasket();
    const r = await place(s, { handover: 'DOOR' });
    expect(r.body.error.code).toBe('DOOR_OFF');
  });

  it('a paid order left at the door is proved by the photo, not the code', async () => {
    const o = await paidDoorOrder();
    expect(getOrder(o.id).address.handover).toBe('DOOR');
    const view = await request(app).get(`/api/v1/orders/${o.id}`).set(auth(o.token));
    expect(view.body.order).toMatchObject({ handover: 'DOOR', leftAtDoor: false, doorPhoto: null });

    // No storage in tests: the route refuses the upload honestly rather than skipping the proof.
    const up = await request(app)
      .post(`${A}/orders/${o.id}/deliver`)
      .send({ doorPhoto: { contentType: 'image/jpeg', dataBase64: 'AAAA' } });
    expect(up.status).toBe(501);
    // Without a photo and without a code, nothing is delivered.
    expect(completeDelivery(o.id, {}).error).toBeTruthy();
    // With the stored photo path (what the route passes after uploading), it is.
    const done = completeDelivery(o.id, { doorPhoto: `${o.id}/door.jpg` });
    expect(done.error).toBeUndefined();
    const out = orderCustomer(getOrder(o.id));
    expect(out).toMatchObject({
      status: 'DELIVERED',
      leftAtDoor: true,
      doorPhoto: `${o.id}/door.jpg`,
    });
    expect(out.timeline.some((t) => 'doorPhoto' in t)).toBe(false);
    expect(COPY.ORDER_DELIVERED(getOrder(o.id)).body).toMatch(/left at your door/);
  });

  it('a hand-it-to-me order still needs the code, photo or not', async () => {
    const s = await shopperWithBasket();
    const r = await place(s, {});
    if (r.body.paymentIntent)
      await request(app)
        .post('/api/v1/payments/verify')
        .set(auth(s.token))
        .send({ paymentId: r.body.paymentIntent.paymentId, success: true });
    const id = r.body.order.id;
    expect(getOrder(id).address.handover).toBe('HAND');
    await request(app).patch(`${A}/orders/${id}/status`).send({ status: 'PACKING' });
    await request(app).patch(`${A}/orders/${id}/status`).send({ status: 'OUT_FOR_DELIVERY' });
    if (getOrder(id).deliveryOtp) {
      expect(completeDelivery(id, { doorPhoto: 'x/door.jpg' }).error).toBeTruthy();
      const nope = await request(app)
        .post(`${A}/orders/${id}/deliver`)
        .send({ doorPhoto: { contentType: 'image/jpeg', dataBase64: 'AAAA' } });
      expect(nope.body.error.code).toBe('NOT_DOOR');
    }
  });
});

describe('WP-3 complaint window', () => {
  async function delivered() {
    const o = await paidDoorOrder();
    completeDelivery(o.id, { doorPhoto: `${o.id}/door.jpg` });
    return o;
  }
  const report = (o) =>
    request(app)
      .post(`/api/v1/orders/${o.id}/issue`)
      .set(auth(o.token))
      .send({ reason: 'DAMAGED', note: 'crushed' });

  it('defaults to 3 hours from delivery', async () => {
    const o = await delivered();
    patchOrder(o.id, (x) => {
      x.deliveredAt = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
    });
    const r = await report(o);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('ISSUE_WINDOW_CLOSED');
    expect(r.body.error.details.windowHours).toBe('3');
  });

  it('inside the window a report is taken', async () => {
    const o = await delivered();
    const r = await report(o);
    expect(r.status).toBe(201);
  });

  it('the window is a setting', async () => {
    const s = await request(app).put(`${A}/business/settings/complaints`).send({ windowHours: 24 });
    expect(s.status).toBe(200);
    const o = await delivered();
    patchOrder(o.id, (x) => {
      x.deliveredAt = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
    });
    expect((await report(o)).status).toBe(201);
    const bad = await request(app)
      .put(`${A}/business/settings/complaints`)
      .send({ windowHours: 0 });
    expect(bad.status).toBe(422);
  });
});
