/**
 * Row 1 (9 Dec 2026): the 7-to-11 delivery window is set by values only. The checkout already read
 * the community's own hours; the order screen did not, and showed the app's built-in "6 am – 12 pm".
 * The customer's order now carries the window's current name and hours (windowInfo), and null when
 * the window has since been removed, so the app shows nothing rather than a wrong time.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings } = await import('../src/store.js');

updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 });

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';

async function shopperIn(com) {
  const mobile = '9348300001';
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: '1101', floor: '11' });
  return { token, addressId: a.body.address.id };
}

describe('row 1 — the order screen shows the community’s own window hours', () => {
  it('a 7-to-11 morning reads 7 to 11 on the order, and nothing once the window is gone', async () => {
    const { body: c } = await request(app).get('/api/v1/communities');
    const com = c.communities[0];
    const set = await request(app)
      .patch(`${A}/communities/${com.id}`)
      .send({
        windows: [
          { key: 'MORNING', label: 'Morning', cutoff: '21:00', start: '07:00', end: '11:00' },
        ],
      });
    expect(set.status).toBe(200);

    const s = await shopperIn(com);
    const { body: cat } = await request(app).get(`${A}/products`);
    for (const p of cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE')) {
      await request(app)
        .put('/api/v1/cart/items')
        .set(auth(s.token))
        .send({ productId: p.id, quantity: 3 });
      const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
      if (cart.body.cart?.meetsMinimum) break;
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
    expect(o.body.order).toBeTruthy();

    const got = await request(app).get(`/api/v1/orders/${o.body.order.id}`).set(auth(s.token));
    expect(got.body.order.windowInfo).toEqual({ label: 'Morning', hours: win.hours });
    expect(got.body.order.windowInfo.hours).toMatch(/^7:00 am – 11:00 am$/);

    // The operator retires MORNING for an evening run: the old order no longer claims hours.
    await request(app)
      .patch(`${A}/communities/${com.id}`)
      .send({
        windows: [
          { key: 'EVENING', label: 'Evening', cutoff: '12:00', start: '17:00', end: '21:00' },
        ],
      });
    const after = await request(app).get(`/api/v1/orders/${o.body.order.id}`).set(auth(s.token));
    expect(after.body.order.windowInfo).toBeNull();
  });
});
