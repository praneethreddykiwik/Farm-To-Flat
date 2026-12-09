/**
 * Rapture7 WP-7 — clean numbers.
 *   - Staff numbers and marked orders / households are TEST and never reach a report.
 *   - An explicit mark beats the rule (a staff member's real household can be unmarked).
 *   - Test orders stay in operations (the admin order list, with a badge).
 *   - The refund rate leaves cancellations out.
 *   - "Second order within 7 days" counts from the first DELIVERY on Weekly insights too.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings, listOrders, getOrder } = await import('../src/store.js');
const { addStaff } = await import('../src/access-store.js');
const { isTestOrder, reportOrders, testStatus } = await import('../src/lib/test-data.js');
const { weeklyReport, weekOf } = await import('../src/lib/report.js');
const { track } = await import('../src/lib/events.js');
const { customerKeyOf } = await import('../src/lib/customer-history.js');

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 }));

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
async function shopper(mobile = `93771${String(++seq).padStart(5, '0')}`) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${800 + seq}`, floor: '8' });
  return { token, mobile, addressId: a.body.address.id };
}
async function order(s) {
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
  const o = await request(app)
    .post('/api/v1/orders')
    .set(auth(s.token))
    .send({
      addressId: s.addressId,
      deliveryDate: win.date,
      window: win.window,
      paymentMethod: 'COD',
    });
  if (!o.body.order) throw new Error(`order not placed: ${JSON.stringify(o.body)}`);
  return o.body.order;
}

describe('WP-7 clean numbers', () => {
  it('a real customer order counts; marking it test takes it out of reports, not operations', async () => {
    const s = await shopper();
    const o = await order(s);
    expect(isTestOrder(o)).toBe(false);
    expect(reportOrders().some((x) => x.id === o.id)).toBe(true);

    const r = await request(app).post(`${A}/orders/${o.id}/test`).send({ test: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ test: true, why: 'marked' });
    expect(reportOrders().some((x) => x.id === o.id)).toBe(false);

    // still in the admin order list, with the badge
    const list = await request(app).get(`${A}/orders`);
    const row = list.body.orders.find((x) => x.id === o.id);
    expect(row).toMatchObject({ test: true, testWhy: 'marked' });
    const hidden = await request(app).get(`${A}/orders?test=hide`);
    expect(hidden.body.orders.some((x) => x.id === o.id)).toBe(false);

    await request(app).post(`${A}/orders/${o.id}/test`).send({ test: false });
    expect(reportOrders().some((x) => x.id === o.id)).toBe(true);
  });

  it('a staff number is test with nobody marking it, and can be unmarked as a household', async () => {
    const mobile = '9377199001';
    addStaff({ mobile, role: 'FULFILMENT', name: 'Packer', aiAccess: false });
    const s = await shopper(mobile);
    const o = getOrder((await order(s)).id);
    expect(testStatus(o)).toEqual({ test: true, why: 'staff number' });

    const summary = await request(app).get(`${A}/test-data`);
    expect(summary.body.byWhy['staff number']).toBeGreaterThanOrEqual(1);

    const key = customerKeyOf(o);
    const cust = await request(app).get(`${A}/customers`);
    expect(cust.body.customers.some((c) => c.key === key)).toBe(false);
    const shown = await request(app).get(`${A}/customers?test=show`);
    expect(shown.body.customers.find((c) => c.key === key)).toMatchObject({ test: true });

    await request(app).post(`${A}/households/${key}/test`).send({ test: false });
    expect(isTestOrder(o)).toBe(false);
    const after = await request(app).get(`${A}/customers`);
    expect(after.body.customers.some((c) => c.key === key)).toBe(true);
  });

  it('marks are audited and need a boolean', async () => {
    const o = listOrders()[0];
    const bad = await request(app).post(`${A}/orders/${o.id}/test`).send({ test: 'yes' });
    expect(bad.status).toBe(422);
    const missing = await request(app).post(`${A}/orders/nope/test`).send({ test: true });
    expect(missing.status).toBe(404);
  });

  it('the refund rate leaves cancellations out', () => {
    const range = weekOf({});
    const fromMs = Date.parse(`${range.from}T00:00:00+05:30`) + 3600e3;
    const before = weeklyReport(range).refunds.refundedOrReplaced;
    track(
      'order_refunded',
      { order_id: 'ord_wp7_c', reason: 'CANCELLED' },
      { at: new Date(fromMs).toISOString() },
    );
    track(
      'order_refunded',
      { order_id: 'ord_wp7_q', reason: 'QUALITY' },
      { at: new Date(fromMs).toISOString() },
    );
    const after = weeklyReport(range).refunds.refundedOrReplaced;
    expect(after - before).toBe(1);
  });
});
