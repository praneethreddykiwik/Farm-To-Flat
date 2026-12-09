/**
 * Rapture7 row 27 — the meal planner's "Confirm tomorrow's order": the tap is an event the app may
 * send, the order it places is marked from_plan, and Weekly insights counts those orders.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings } = await import('../src/store.js');
const { listEvents, track } = await import('../src/lib/events.js');
const { plannerUsage } = await import('../src/lib/planner-usage.js');
const { addDaysISO, istInstantMs, todayISO } = await import('../src/lib/dates.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
async function shopper() {
  const mobile = `93927${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const com = (await request(app).get('/api/v1/communities')).body.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${700 + seq}`, floor: '7' });
  return { token, addressId: a.body.address.id };
}
async function order(ctx, extra = {}) {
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
const placed = (id) =>
  listEvents({ name: 'order_placed', toMs: Infinity }).find((e) => e.props.order_id === id).props;

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 }));

describe('row 27: orders from the planner', () => {
  it('the app may send plan_order_confirmed', async () => {
    const ctx = await shopper();
    const r = await request(app)
      .post('/api/v1/events')
      .set(auth(ctx.token))
      .send({ name: 'plan_order_confirmed', props: { cash: false } });
    expect(r.status).toBe(202);
  });

  it('an order from the confirm screen is from_plan; any other is not', async () => {
    const ctx = await shopper();
    const a = await order(ctx, { fromPlan: true });
    const b = await order(ctx);
    expect(placed(a.id).from_plan).toBe(true);
    expect(placed(b.id).from_plan).toBe(false);
  });

  it('refuses a fromPlan that is not true or false', async () => {
    const ctx = await shopper();
    const r = await request(app)
      .post('/api/v1/orders')
      .set(auth(ctx.token))
      .send({ addressId: ctx.addressId, deliveryDate: todayISO(), window: 'x', fromPlan: 'yes' });
    expect(r.status).toBe(422);
  });

  it('Weekly insights counts the taps, the orders and the households, never who', () => {
    const d = addDaysISO(todayISO(), -90);
    const at = new Date(istInstantMs(d, '20:00')).toISOString();
    track('plan_order_confirmed', {}, { customerId: 'cu_p1', at });
    track('plan_order_confirmed', {}, { customerId: 'cu_p2', at });
    track('order_placed', { from_plan: true }, { customerId: 'cu_p1', at });
    track('order_placed', { from_plan: true }, { customerId: 'cu_p1', at });
    track('order_placed', { from_plan: false }, { customerId: 'cu_p3', at });
    const u = plannerUsage({ from: d, to: d });
    expect(u.steps.find((s) => s.key === 'plan_order_confirmed')).toMatchObject({
      people: 2,
      times: 2,
    });
    expect(u.planOrders).toEqual({ orders: 2, households: 1 });
    expect(JSON.stringify(u)).not.toContain('cu_p');
  });
});
