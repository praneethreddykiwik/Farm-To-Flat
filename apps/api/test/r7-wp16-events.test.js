/**
 * Rapture7 WP-16 — every NOW event fires: order_placed with handover / reorder / fees,
 * order_edited, order_delivered with left_at_door, complaint, feedback, wastage, ticket and exit.
 * Free text (notes, messages, comments) never goes into an event.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings, getOrder } = await import('../src/store.js');
const { listEvents } = await import('../src/lib/events.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const ev = (name, pred = () => true) =>
  listEvents({ name, toMs: Infinity }).filter((e) => pred(e.props));
let seq = 0;
async function shopper() {
  const mobile = `93998${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const com = (await request(app).get('/api/v1/communities')).body.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${500 + seq}`, floor: '5' });
  return { token, addressId: a.body.address.id };
}
async function order(ctx) {
  const { body: cat } = await request(app).get(`${A}/products`);
  for (const p of cat.products
    .filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE')
    .slice(0, 3))
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(ctx.token))
      .send({ productId: p.id, quantity: 10 });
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

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 }));

describe('WP-16 events', () => {
  it('order_placed carries handover, reorder and fees; a same basket is a reorder', async () => {
    const ctx = await shopper();
    const a = await order(ctx);
    const b = await order(ctx);
    const pa = ev('order_placed', (p) => p.order_id === a.id)[0].props;
    const pb = ev('order_placed', (p) => p.order_id === b.id)[0].props;
    expect(pa).toMatchObject({ handover: 'HAND', on_short: 'REFUND', reorder: false });
    expect(pb.reorder).toBe(true);
    expect(typeof pa.delivery_fee).toBe('number');
    expect(typeof pa.fees_total).toBe('number');
  });

  it('order_edited fires on a change', async () => {
    const ctx = await shopper();
    const o = await order(ctx);
    const line = o.items[0];
    const r = await request(app)
      .post(`/api/v1/orders/${o.id}/remove-items`)
      .set(auth(ctx.token))
      .send({ items: [{ productId: line.productId, quantity: 0 }] });
    expect(r.status).toBe(200);
    expect(ev('order_edited', (p) => p.order_id === o.id)[0].props).toMatchObject({
      change: 'REMOVE',
    });
  });

  it('delivery, complaint and feedback fire without the customer’s words', async () => {
    const ctx = await shopper();
    const o = await order(ctx);
    for (const s of ['PACKING', 'OUT_FOR_DELIVERY'])
      await request(app).patch(`${A}/orders/${o.id}/status`).send({ status: s });
    const otp = getOrder(o.id).deliveryOtp;
    const d = await request(app)
      .post(`${A}/orders/${o.id}/deliver`)
      .send({ otp, collectedPaise: Number(getOrder(o.id).totalPaise) });
    expect(d.status).toBe(200);
    expect(ev('order_delivered', (p) => p.order_id === o.id)[0].props.left_at_door).toBe(false);

    const c = await request(app)
      .post(`/api/v1/orders/${o.id}/issue`)
      .set(auth(ctx.token))
      .send({ reason: 'QUALITY', note: 'The spinach was wilted, flat 504' });
    expect(c.status).toBe(201);
    const cp = ev('complaint_raised', (p) => p.order_id === o.id)[0].props;
    expect(cp.reason).toBe('QUALITY');
    expect(JSON.stringify(cp)).not.toContain('wilted');

    const f = await request(app)
      .put(`/api/v1/orders/${o.id}/review`)
      .set(auth(ctx.token))
      .send({ rating: 4, comment: 'Lovely coriander' });
    expect(f.status).toBe(200);
    const fp = ev('feedback_given', (p) => p.order_id === o.id)[0].props;
    expect(fp).toMatchObject({ rating: 4, has_comment: true });
    expect(JSON.stringify(fp)).not.toContain('coriander');
  });

  it('wastage and ticket fire', async () => {
    const { body } = await request(app).get(`${A}/products`);
    const pid = body.products[0].id;
    const w = await request(app)
      .put(`${A}/procurement/wastage/2026-12-08/${pid}`)
      .send({ usedQty: 2, wastedQty: 0.5 });
    expect(w.status).toBe(200);
    expect(
      ev('wastage_recorded', (p) => p.product_id === pid && p.date === '2026-12-08').length,
    ).toBe(1);

    const ctx = await shopper();
    const t = await request(app)
      .post('/api/v1/support/tickets')
      .set(auth(ctx.token))
      .send({ category: 'PAYMENT', message: 'My refund for flat 509 has not come' });
    expect(t.status).toBe(201);
    const tp = ev('ticket_opened', (p) => p.ticket_id === t.body.ticket.id)[0].props;
    expect(tp.category).toBe('PAYMENT');
    expect(JSON.stringify(tp)).not.toContain('refund for');
  });
});

describe('D8 sign-ups without an order', () => {
  it('counts an account that signed in but never ordered', async () => {
    const before = (await request(app).get(`${A}/report/weekly`)).body.signupsNoOrder;
    await shopper(); // signs in and saves an address, never orders
    const after = (await request(app).get(`${A}/report/weekly`)).body.signupsNoOrder;
    expect(after.total).toBe(before.total + 1);
    expect(after.byAge[0].n).toBe(before.byAge[0].n + 1);
    expect(JSON.stringify(after)).not.toMatch(/9399\d{6}/);
  });
});
