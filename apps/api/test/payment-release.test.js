/**
 * Tracker 15 Dec 2026, rows 167 and 169: a customer used ₹30 of wallet money with an online
 * payment, closed the payment sheet and pressed Back. Sometimes they landed back on the basket with
 * the wallet money returned; sometimes on an order "waiting for payment" with the wallet money gone
 * for up to half an hour. Which one depended on the wording of the gateway's error.
 *
 * POST /payments/release lets the app ask, whatever the error said. Here (no gateway configured, as
 * in local and test runs) no money can have moved, so the payment is released: wallet back, basket
 * back, coupon free, order PAYMENT_FAILED — the same as a cancel. With the live gateway the route
 * first asks Razorpay for the attempts and releases only when none is paid or in progress; that
 * branch is covered with a stubbed gateway below.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;

async function load() {
  const { app } = await import('../src/index.js');
  const store = await import('../src/store.js');
  const cs = await import('../src/customer-store.js');
  return { app, store, cs };
}

/** A customer with ₹30 in the wallet and a basket over the minimum, ready to check out. */
async function readyCustomer(app, cs) {
  const mobile = `93320${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const cid = v.body.customer.id;
  cs.ledgerPush(cid, 'CREDIT', 3000, 'REFERRAL', `ref-${seq}`, 'Referral reward');
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: '101', floor: '1' });
  const { body: cat } = await request(app).get('/api/v1/admin/products');
  const avail = cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE');
  for (const p of avail) {
    const put = await request(app)
      .put('/api/v1/cart/items')
      .set(auth(token))
      .send({ productId: p.id, quantity: 4 });
    if (put.status >= 400) continue;
    const cart = await request(app).get('/api/v1/cart').set(auth(token));
    if (cart.body?.cart?.meetsMinimum && cart.body.cart.items.length >= 3) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${a.body.address.id}`)
    .set(auth(token));
  const win = w.body.windows.find((x) => x.isOpen);
  return { token, cid, addressId: a.body.address.id, win };
}

async function placeOnline(app, s) {
  const r = await request(app).post('/api/v1/orders').set(auth(s.token)).send({
    addressId: s.addressId,
    deliveryDate: s.win.date,
    window: s.win.window,
    paymentMethod: 'PREPAID',
    useWallet: true,
  });
  if (!r.body.order) throw new Error(`order not placed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

describe('releasing a payment the customer walked away from', () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('../src/lib/razorpay.js');
  });

  describe('no gateway configured (local and test)', () => {
    let env;
    beforeEach(async () => {
      env = await load();
    });

    it('returns the wallet money and the basket at once, and the order is not an order', async () => {
      const { app, cs } = env;
      const s = await readyCustomer(app, cs);
      const placed = await placeOnline(app, s);
      expect(placed.order.status).toBe('PENDING_PAYMENT');
      expect(cs.getWallet(s.cid).balancePaise).toBe(0); // ₹30 held for the order

      const r = await request(app)
        .post('/api/v1/payments/release')
        .set(auth(s.token))
        .send({ paymentId: placed.paymentIntent.paymentId });
      expect(r.status).toBe(200);
      expect(r.body.released).toBe(true);
      expect(r.body.order.status).toBe('PAYMENT_FAILED');
      expect(r.body.walletBalancePaise).toBe('3000');
      expect(cs.getWallet(s.cid).balancePaise).toBe(3000);

      const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
      expect(cart.body.cart.items.length).toBeGreaterThan(0);
    });

    it('is safe to call twice: the wallet comes back once', async () => {
      const { app, cs } = env;
      const s = await readyCustomer(app, cs);
      const placed = await placeOnline(app, s);
      const send = () =>
        request(app)
          .post('/api/v1/payments/release')
          .set(auth(s.token))
          .send({ paymentId: placed.paymentIntent.paymentId });
      await send();
      const again = await send();
      expect(again.body.released).toBe(true);
      expect(cs.getWallet(s.cid).balancePaise).toBe(3000);
    });

    it("refuses another customer's payment", async () => {
      const { app, cs } = env;
      const s = await readyCustomer(app, cs);
      const other = await readyCustomer(app, cs);
      const placed = await placeOnline(app, s);
      const r = await request(app)
        .post('/api/v1/payments/release')
        .set(auth(other.token))
        .send({ paymentId: placed.paymentIntent.paymentId });
      expect(r.status).toBe(404);
      expect(cs.getWallet(s.cid).balancePaise).toBe(0);
    });
  });

  describe('live gateway: Razorpay decides', () => {
    const stub = (attempts) =>
      vi.doMock('../src/lib/razorpay.js', async (orig) => ({
        ...(await orig()),
        razorpayEnabled: true,
        createRazorpayOrder: async () => ({ id: `order_test_${++seq}` }),
        fetchPaymentsForOrder: async () => attempts,
      }));

    it.each([
      ['an attempt still pending (UPI app open)', [{ status: 'created' }]],
      ['an authorised attempt', [{ status: 'authorized' }]],
      ['a captured attempt', [{ status: 'failed' }, { status: 'captured' }]],
      ['the gateway unreachable', null],
    ])('keeps the order waiting when there is %s', async (_, attempts) => {
      stub(attempts);
      const { app, cs } = await load();
      const s = await readyCustomer(app, cs);
      const placed = await placeOnline(app, s);
      const r = await request(app)
        .post('/api/v1/payments/release')
        .set(auth(s.token))
        .send({ paymentId: placed.paymentIntent.paymentId });
      expect(r.status).toBe(200);
      expect(r.body.released).toBe(false);
      expect(cs.getWallet(s.cid).balancePaise).toBe(0);
    });

    it.each([
      ['no attempt at all', []],
      ['only failed attempts', [{ status: 'failed' }, { status: 'failed' }]],
    ])('releases when there is %s', async (_, attempts) => {
      stub(attempts);
      const { app, cs } = await load();
      const s = await readyCustomer(app, cs);
      const placed = await placeOnline(app, s);
      const r = await request(app)
        .post('/api/v1/payments/release')
        .set(auth(s.token))
        .send({ paymentId: placed.paymentIntent.paymentId });
      expect(r.body.released).toBe(true);
      expect(cs.getWallet(s.cid).balancePaise).toBe(3000);
    });
  });
});
