/**
 * Rapture7 WP-13 — the farm-to-door tracker.
 *   - Six stages; "Harvested" moves only on a staff tap per farm batch; the rest follow the board.
 *   - order_stage_changed on every staff tap.
 *   - Short items follow the checkout choice: replaced (told what with) or refunded to the wallet,
 *     said in the "on its way" message.
 *   - "Running late" goes once per morning to households not yet delivered.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings, getOrder } = await import('../src/store.js');
const { listEvents } = await import('../src/lib/events.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
async function shopper() {
  const mobile = `93996${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const com = (await request(app).get('/api/v1/communities')).body.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${900 + seq}`, floor: '9' });
  return { token, addressId: a.body.address.id };
}
async function order(ctx, extra = {}) {
  const { body: cat } = await request(app).get(`${A}/products`);
  let n = 0;
  for (const p of cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE')) {
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(ctx.token))
      .send({ productId: p.id, quantity: 3 });
    n += 1;
    if (
      n >= 2 &&
      (await request(app).get('/api/v1/cart').set(auth(ctx.token))).body.cart?.meetsMinimum
    )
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
      ...extra,
    });
  expect(r.status).toBe(201);
  return r.body.order;
}
const mine = async (ctx, id) =>
  (await request(app).get(`/api/v1/orders/${id}`).set(auth(ctx.token))).body.order;
const status = (id, s) => request(app).patch(`${A}/orders/${id}/status`).send({ status: s });

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 }));

describe('WP-13 tracker', () => {
  it('moves through the stages on staff taps only', async () => {
    const ctx = await shopper();
    const o = await order(ctx);
    let t = (await mine(ctx, o.id)).tracker;
    expect(t.stages.map((s) => s.key)).toEqual([
      'PLACED',
      'LOCKED',
      'HARVESTED',
      'PACKED',
      'ON_ITS_WAY',
      'DELIVERED',
    ]);
    expect(t.stages.find((s) => s.current).key).toBe('PLACED');

    const h = await request(app)
      .post(`${A}/orders/harvest`)
      .send({ date: o.deliveryDate, note: 'Palakura from Shankarpally' });
    expect(h.status).toBe(201);
    t = (await mine(ctx, o.id)).tracker;
    expect(t.stages.find((s) => s.current).key).toBe('HARVESTED');
    expect(t.harvest.note).toBe('Palakura from Shankarpally');
    const list = await request(app).get(`${A}/orders/harvest?date=${o.deliveryDate}`);
    expect(list.body.batches[0]).toMatchObject({ farmKey: 'all', photo: false });
    expect(list.body.batches[0].orders).toBeGreaterThanOrEqual(1);

    expect((await status(o.id, 'PACKING')).status).toBe(200);
    expect((await mine(ctx, o.id)).tracker.stages.find((s) => s.current).key).toBe('PACKED');
    const stages = listEvents({ name: 'order_stage_changed', toMs: Infinity })
      .filter((e) => e.props.order_id === o.id)
      .map((e) => e.props.stage);
    expect(stages).toEqual(expect.arrayContaining(['HARVESTED', 'PACKED']));
  });

  it('a short item follows the checkout choice and is said on the way', async () => {
    const ctxA = await shopper();
    const a = await order(ctxA, { onShort: 'REPLACE' });
    expect((await mine(ctxA, a.id)).onShort).toBe('REPLACE');
    const lineA = a.items[0];
    const need = await request(app)
      .post(`${A}/orders/${a.id}/short`)
      .send({ productId: lineA.productId });
    expect(need.status).toBe(422);
    const rep = await request(app)
      .post(`${A}/orders/${a.id}/short`)
      .send({ productId: lineA.productId, replacement: 'Mint' });
    expect(rep.status).toBe(200);
    expect((await mine(ctxA, a.id)).shorts[0]).toMatchObject({
      outcome: 'REPLACED',
      replacedWith: 'Mint',
    });
    expect(
      (
        await request(app)
          .post(`${A}/orders/${a.id}/short`)
          .send({ productId: lineA.productId, replacement: 'Mint' })
      ).status,
    ).toBe(409);

    const ctxB = await shopper();
    const b = await order(ctxB); // no choice sent: the money back
    const before = getOrder(b.id).totalPaise;
    const lineB = b.items[0];
    const ref = await request(app)
      .post(`${A}/orders/${b.id}/short`)
      .send({ productId: lineB.productId });
    expect(ref.status).toBe(200);
    expect(Number(getOrder(b.id).totalPaise)).toBeLessThan(Number(before)); // cash: off the bill
    expect((await mine(ctxB, b.id)).shorts[0]).toMatchObject({ outcome: 'REFUNDED' });

    await status(b.id, 'PACKING');
    await status(b.id, 'OUT_FOR_DELIVERY');
    const feed = await request(app).get('/api/v1/notifications').set(auth(ctxB.token));
    const out = feed.body.notifications.find((n) => n.type === 'ORDER_OUT');
    expect(out.body).toContain(`${lineB.name} was short this morning. We took it off your bill.`);
    expect(out.body).not.toMatch(/\d{1,2}:\d{2}/);
  });

  it('sends "running late" once, to households not yet delivered', async () => {
    const ctx = await shopper();
    const o = await order(ctx);
    const r = await request(app).post(`${A}/orders/running-late`).send({ date: o.deliveryDate });
    expect(r.status).toBe(200);
    expect(r.body.sent).toBeGreaterThanOrEqual(1);
    const feed = await request(app).get('/api/v1/notifications').set(auth(ctx.token));
    expect(feed.body.notifications.some((n) => n.type === 'ORDER_LATE')).toBe(true);
    expect((await mine(ctx, o.id)).tracker.late).toBe(true);
    expect(
      (await request(app).post(`${A}/orders/running-late`).send({ date: o.deliveryDate })).status,
    ).toBe(409);
  });

  it('says "no deliveries due" on a morning with none, not "every order is delivered" (row 157)', async () => {
    const r = await request(app).post(`${A}/orders/running-late`).send({ date: '2030-01-02' });
    expect(r.status).toBe(422);
    expect(r.body.error?.message || r.body.message).toMatch(/No deliveries are due this morning/);
  });
});
