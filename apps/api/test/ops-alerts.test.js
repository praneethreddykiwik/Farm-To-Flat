/**
 * Operator alerts and stuck refunds (3 Dec 2026).
 *
 * What went wrong: a refund Razorpay kept refusing was tried 12 times and then abandoned; the
 * count lived in memory, so every deploy began it again and re-sent "Refund needs a human" about
 * the same old refund; Razorpay's reason was never kept; and the alert itself existed only as a
 * push on a phone, with nowhere in the console to read it or mark it dealt with.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const gateway = { fail: null, refundCalls: 0, refundedAtGateway: null, canRead: null };
vi.mock('../src/lib/razorpay.js', async (importOriginal) => ({
  ...(await importOriginal()),
  razorpayEnabled: true,
  razorpayKeyId: 'rzp_test_fake',
  createRazorpayOrder: async () => ({ id: `order_T${Math.random().toString(36).slice(2, 10)}` }),
  createRazorpayRefund: async () => {
    gateway.refundCalls += 1;
    if (gateway.fail) throw new Error(gateway.fail);
    return { id: 'rfnd_ok' };
  },
  fetchRazorpayPayment: async () =>
    gateway.refundedAtGateway == null ? null : { amount_refunded: gateway.refundedAtGateway },
  probeRazorpayPayment: async () => ({ canRead: gateway.canRead, httpStatus: null, said: null }),
  fetchPaymentsForOrder: async () => [],
}));

const { app } = await import('../src/index.js');
const { capturePayment } = await import('../src/lib/capture.js');
const lifecycle = await import('../src/lib/order-lifecycle.js');
const { cancelOrder, retryFailedRefunds, refundState, refundRetryDelayMs } = lifecycle;
const { getPayment } = await import('../src/customer-store.js');
const { listAlerts } = await import('../src/lib/staff-notify.js');
const { roleMayAccess } = await import('../src/routes/admin/auth.js');
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const NO_BALANCE = 'Your account does not have enough balance to carry out the refund operation.';
const settle = () => new Promise((r) => setTimeout(r, 20)); // the gateway leg is fire-and-forget
const later = (ms) => ({ now: Date.now() + ms });
const HOUR = 60 * 60 * 1000;

let n = 0;
async function paidOrder() {
  n += 1;
  const mobile = `96650001${String(n).padStart(2, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const { body: c } = await request(app).get('/api/v1/communities');
  const community = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: community.id, block: community.blocks[0], flat: '808', floor: '8' });
  const { body } = await request(app).get('/api/v1/admin/products');
  for (const p of body.products
    .filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE')
    .slice(0, 6))
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(token))
      .send({ productId: p.id, quantity: 6 });
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${a.body.address.id}`)
    .set(auth(token));
  const win = w.body.windows.find((x) => x.isOpen);
  const r = await request(app)
    .post('/api/v1/orders')
    .set(auth(token))
    .send({
      idempotencyKey: `ops-alerts-${mobile}`,
      addressId: a.body.address.id,
      deliveryDate: win.date,
      window: win.window,
    });
  const pid = r.body.paymentIntent.paymentId;
  await capturePayment({
    paymentId: pid,
    razorpayPaymentId: `pay_gw_${n}`,
    source: 'webhook',
    amountPaise: r.body.paymentIntent.amountPaise,
    currency: 'INR',
  });
  return { orderId: r.body.order.id, orderNumber: r.body.order.orderNumber, paymentId: pid };
}
const alertFor = (paymentId) => listAlerts().find((a) => a.data?.paymentId === paymentId);

beforeEach(() => {
  gateway.fail = null;
  gateway.refundCalls = 0;
  gateway.refundedAtGateway = null;
  gateway.canRead = null;
});

describe('a refund Razorpay keeps refusing', () => {
  it('keeps Razorpay’s reason, tells the owner what to do, and does not start over', async () => {
    gateway.fail = NO_BALANCE;
    const { orderId, orderNumber, paymentId } = await paidOrder();
    cancelOrder(orderId);
    await settle();

    // First failure: saved with the reason, one alert that says why.
    let s = refundState(paymentId);
    expect(s.attempts).toBe(1);
    expect(s.reason).toBe(NO_BALANCE);
    expect(s.advice).toMatch(/Add funds/);
    let alert = alertFor(paymentId);
    expect(alert.title).toBe('Refund failed — retrying');
    expect(alert.body).toContain(orderNumber);
    expect(alert.body).toContain(NO_BALANCE);

    // Not tried again before it is due.
    expect((await retryFailedRefunds()).tried).toBe(0);

    // Five more tries, each when due: after an hour of failing the owner is told it needs them.
    for (let i = 0; i < 5; i += 1)
      expect((await retryFailedRefunds(later(refundRetryDelayMs(i + 1) + 1000))).tried).toBe(1);
    s = refundState(paymentId);
    expect(s.attempts).toBe(6);
    alert = alertFor(paymentId);
    expect(alert.title).toBe('Refund needs you');
    expect(alert.body).toMatch(/Add funds/);
    expect(alert.count).toBe(2); // the first failure and this — the same line, not six of them
    expect(listAlerts().filter((a) => a.data?.paymentId === paymentId)).toHaveLength(1);

    // It now waits an hour between tries, and saying "needs you" is not repeated.
    // (The next try is timed from the real clock, so these are measured from now.)
    expect((await retryFailedRefunds(later(20 * 60 * 1000))).tried).toBe(0);
    expect((await retryFailedRefunds(later(HOUR + 1000))).tried).toBe(1);
    expect(alertFor(paymentId).count).toBe(2);
    expect(refundState(paymentId).attempts).toBe(7);

    // The owner adds funds: the next try goes through, the alert closes itself.
    gateway.fail = null;
    const pass = await retryFailedRefunds(later(3 * HOUR));
    expect(pass.refundedPaise).toBeGreaterThan(0);
    expect(getPayment(paymentId).refundFailed).toBeFalsy();
    expect(refundState(paymentId).resolved).toBe('REFUNDED');
    expect(alertFor(paymentId).status).toBe('DONE');
    // The good news is the last line of the same alert's history, not a new thing to do.
    expect(alertFor(paymentId).title).toBe('Refund went through');
    expect(listAlerts().filter((a) => a.data?.paymentId === paymentId)).toHaveLength(1);
  });

  it('gives the reason at once for a refund that was already failing before tries were saved', async () => {
    gateway.fail = 'gateway timeout';
    const { orderId, paymentId } = await paidOrder();
    cancelOrder(orderId);
    await settle();
    // What a restart on the old version left behind: failed = true in the database, nothing else.
    const { removeOps } = await import('../src/ops-store.js');
    await removeOps('refundState', paymentId);
    await removeOps('staffAlert', alertFor(paymentId).id);
    getPayment(paymentId).refundFailed = true;

    gateway.fail = NO_BALANCE;
    expect((await retryFailedRefunds()).tried).toBe(1);
    const alert = alertFor(paymentId);
    expect(alert.title).toBe('Refund needs you');
    expect(alert.body).toContain(NO_BALANCE);
    // and only once
    await retryFailedRefunds(later(HOUR));
    expect(alertFor(paymentId).count).toBe(1);
  });

  it('stops asking when Razorpay shows the money already went back by hand', async () => {
    gateway.fail = NO_BALANCE;
    const { orderId, paymentId } = await paidOrder();
    cancelOrder(orderId);
    await settle();
    const calls = gateway.refundCalls;
    gateway.refundedAtGateway = Number(getPayment(paymentId).amountPaise);
    const pass = await retryFailedRefunds(later(HOUR));
    expect(pass.tried).toBe(0);
    expect(gateway.refundCalls).toBe(calls); // no second refund was asked for
    expect(getPayment(paymentId).refundFailed).toBeFalsy();
    expect(refundState(paymentId).resolved).toBe('REFUNDED_AT_GATEWAY');
    expect(alertFor(paymentId).status).toBe('DONE');
  });

  it('stops after the last try, and says so once', async () => {
    expect(refundRetryDelayMs(1)).toBe(10 * 60 * 1000);
    expect(refundRetryDelayMs(6)).toBe(HOUR);
    expect(refundRetryDelayMs(29)).toBe(6 * HOUR);
    gateway.fail = NO_BALANCE;
    const { orderId, paymentId } = await paidOrder();
    cancelOrder(orderId);
    await settle();
    for (let i = 1; i < lifecycle.REFUND_MAX_ATTEMPTS; i += 1)
      await retryFailedRefunds(later(refundRetryDelayMs(i) + 1000));
    const s = refundState(paymentId);
    expect(s.attempts).toBe(lifecycle.REFUND_MAX_ATTEMPTS);
    expect(s.gaveUpAt).toBeTruthy();
    expect(alertFor(paymentId).title).toBe('Refund stopped retrying');
    expect((await retryFailedRefunds(later(100 * HOUR))).tried).toBe(0);
  });
});

describe('the alerts list in the console', () => {
  it('shows a stuck refund with its reason, retries it on request, and can be marked done', async () => {
    gateway.fail = NO_BALANCE;
    const { orderId, orderNumber, paymentId } = await paidOrder();
    cancelOrder(orderId);
    await settle();

    const list = await request(app).get('/api/v1/admin/alerts?status=open');
    expect(list.status).toBe(200);
    const row = list.body.alerts.find((a) => a.data?.paymentId === paymentId);
    expect(row.refund.reason).toBe(NO_BALANCE);
    expect(row.refund.orderNumber).toBe(orderNumber);
    expect(row.refund.attempts).toBe(1);
    expect(row.refund.nextRetryAt).toBeTruthy();
    expect(list.body.openCount).toBeGreaterThan(0);

    // Retry now while it still fails: told why, nothing pretended.
    const bad = await request(app).post(`/api/v1/admin/alerts/${row.id}/retry-refund`);
    expect(bad.body.result.ok).toBe(false);
    expect(bad.body.result.reason).toBe(NO_BALANCE);
    expect(bad.body.alert.refund.attempts).toBe(2);

    // Cause fixed: retry now goes through and the alert closes.
    gateway.fail = null;
    const good = await request(app).post(`/api/v1/admin/alerts/${row.id}/retry-refund`);
    expect(good.body.result.ok).toBe(true);
    expect(Number(good.body.result.refundedPaise)).toBeGreaterThan(0);
    expect(good.body.alert.status).toBe('DONE');
    // Pressing it again cannot refund twice.
    const calls = gateway.refundCalls;
    const again = await request(app).post(`/api/v1/admin/alerts/${row.id}/retry-refund`);
    expect(again.body.result.code).toBe('ALREADY_REFUNDED');
    expect(gateway.refundCalls).toBe(calls);
  });

  it('keeps a cancellation request and can mark it dealt with; refuses what is not a refund', async () => {
    const { notifyAdmins } = await import('../src/lib/staff-notify.js');
    const a = notifyAdmins({
      title: 'Cancellation requested',
      body: 'F2F-1 · Test',
      data: { type: 'CANCEL_REQUEST', orderId: 'o1' },
    });
    const retry = await request(app).post(`/api/v1/admin/alerts/${a.id}/retry-refund`);
    expect(retry.status).toBe(409);
    const done = await request(app)
      .post(`/api/v1/admin/alerts/${a.id}/done`)
      .send({ note: 'Called the customer' });
    expect(done.body.alert.status).toBe('DONE');
    expect(done.body.alert.doneNote).toBe('Called the customer');
    const open = await request(app).get('/api/v1/admin/alerts?status=open');
    expect(open.body.alerts.some((x) => x.id === a.id)).toBe(false);
    expect((await request(app).post('/api/v1/admin/alerts/nope/done').send({})).status).toBe(404);
  });

  it('explains "Access is forbidden" by whether the keys can open the payment, and shows the money', async () => {
    gateway.fail = 'Access is forbidden';
    gateway.canRead = true;
    const a = await paidOrder();
    cancelOrder(a.orderId);
    await settle();
    expect(refundState(a.paymentId).advice).toMatch(/refunds through the API are not switched on/);

    gateway.canRead = false;
    const b = await paidOrder();
    cancelOrder(b.orderId);
    await settle();
    expect(refundState(b.paymentId).advice).toMatch(/cannot open this payment at all/);
    expect(refundState(b.paymentId).advice).toMatch(/test mode/i);

    const list = await request(app).get('/api/v1/admin/alerts?status=open');
    const row = list.body.alerts.find((x) => x.data?.paymentId === b.paymentId);
    expect(row.refund.gatewayCanRead).toBe(false);
    expect(row.refund.razorpayPaymentId).toMatch(/^pay_gw_/);
    // The numbers that explain "order total" against "amount to refund".
    const pay = getPayment(b.paymentId);
    expect(row.refund.paidViaRazorpayPaise).toBe(String(pay.amountPaise));
    expect(Number(row.refund.orderTotalPaise)).toBe(
      Number(row.refund.paidViaRazorpayPaise) + Number(row.refund.paidFromWalletPaise),
    );
    expect(row.refund.orderPayments).toHaveLength(1);
  });

  it('is for admins and the owner only', () => {
    for (const role of ['FULFILMENT', 'PROCUREMENT']) {
      expect(roleMayAccess(role, '/alerts', 'GET')).toBe(false);
      expect(roleMayAccess(role, '/alerts/x/retry-refund', 'POST')).toBe(false);
    }
    expect(roleMayAccess('ADMIN', '/alerts', 'GET')).toBe(true);
    expect(roleMayAccess('SUPER_ADMIN', '/alerts/x/retry-refund', 'POST')).toBe(true);
  });
});
