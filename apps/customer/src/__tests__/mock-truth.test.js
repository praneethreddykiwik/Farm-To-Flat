/**
 * The mock must answer in the server's shapes.
 *
 * Two bugs a tester found (a top-up toast saying ₹0, a coupon line saying "undefined") and several
 * more found by reading (a refused coupon shown as applied, "Order confirmed" for a payment that was
 * turned away, a cash order reading "Pay at the door ₹0") all hid behind a mock that answered more
 * simply than the real API. Each block here names the server code it mirrors.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { handle, mockState } from '../api/mock/server';
import { couponState } from '../lib/coupon';
import { itemsAddedCopy, itemsNotAddedCopy, verifyOutcome } from '../lib/paymentOutcome';
import { orderPaymentRow, reorderLines } from '../lib/bill';

const H = { Authorization: 'Bearer test' };
const ok = async (m, p, b) => {
  const r = await handle(m, p, b, H);
  if (r.status >= 400) throw new Error(`${m} ${p} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const openWindow = async () => (await ok('GET', '/delivery-windows')).windows.find((w) => w.isOpen);
const fill = async () => {
  await ok('PUT', '/cart/items', { productId: 'p_mutton', quantity: '1' }); // ₹840
};
const place = async (extra = {}) => {
  const win = await openWindow();
  return ok('POST', '/orders', {
    addressId: mockState.addresses[0].id,
    deliveryDate: win.date,
    window: win.window,
    ...extra,
  });
};

describe('mock answers in the server’s shapes', () => {
  beforeAll(async () => {
    await handle('POST', '/auth/otp/request', { mobile: '9848000000' });
    await handle('POST', '/auth/otp/verify', { mobile: '9848000000', otp: '123456' });
    await ok('POST', '/addresses', {
      communityId: 'com_cyberzon',
      block: 'Tower B',
      flat: '1204',
      recipientName: 'Vivek',
    });
  });

  it('GET /support says whether cash is on offer (routes/support.js)', async () => {
    const r = await handle('GET', '/support', undefined, {});
    expect(r.status).toBe(200);
    expect(typeof r.body.payment.codEnabled).toBe('boolean');
    expect(Number(r.body.payment.codMaxOrderPaise)).toBeGreaterThan(0);
    expect(r.body.support).toHaveProperty('email');
    expect(r.body.features.nudges).toHaveProperty('countdown');
  });

  it('GET /coupons lists offers with their terms (serialize.js couponPublic)', async () => {
    const { coupons } = await ok('GET', '/coupons?subtotal=20000');
    expect(coupons.length).toBeGreaterThan(0);
    for (const c of coupons) {
      expect(c.label, c.code).toBeTruthy();
      expect(c.discountText, c.code).toBeTruthy();
      expect(typeof c.meetsMinimum).toBe('boolean');
      expect(typeof c.alreadyUsed).toBe('boolean');
      expect(c).not.toHaveProperty('globalCap'); // terms only, never the caps
      expect(c).not.toHaveProperty('redeemedCount');
    }
    const welcome = coupons.find((c) => c.code === 'FARM-WELCOME');
    expect(welcome.meetsMinimum).toBe(false);
    expect(welcome.unlockText).toBe('Add ₹300 more to unlock');
    // expired and fully-claimed codes are not offered
    expect(coupons.map((c) => c.code)).not.toContain('FARM-EXPIRED');
    expect(coupons.map((c) => c.code)).not.toContain('FARM-K7QD9X4M');
  });

  it('the basket carries every bill field, and a refused code stays on with its reason', async () => {
    await fill();
    let cart = (await ok('POST', '/cart/coupon', { code: 'FARM-WELCOME' })).cart;
    for (const k of [
      'chargeLines',
      'chargesTotalPaise',
      'taxLabel',
      'taxPaise',
      'taxRates',
      'offer',
    ])
      expect(cart, k).toHaveProperty(k);
    expect(cart.couponError).toBeNull();
    expect(cart.freeItem).toBeNull();
    expect(couponState(cart).applied).toBe(true);
    expect(Number(cart.walletBalancePaise)).toBe(0);

    // Take the basket under the code's ₹500 minimum: the code stays, takes nothing off, says why.
    await ok('PUT', '/cart/items', { productId: 'p_mutton', quantity: '0' });
    await ok('PUT', '/cart/items', { productId: 'p_tomato', quantity: '1.5' }); // ₹54
    cart = (await ok('GET', '/cart')).cart;
    expect(cart.coupon.code).toBe('FARM-WELCOME');
    expect(cart.coupon.discountPaise).toBe('0');
    expect(cart.couponDiscountPaise).toBe('0');
    expect(cart.couponError.code).toBe('MIN_ORDER_NOT_MET');
    expect(cart.coupon.error).toEqual(cart.couponError);
    const s = couponState(cart);
    expect(s.applied).toBe(false);
    expect(s.error).toMatch(/more to use this code/);
    await ok('DELETE', '/cart/coupon');
    await ok('PUT', '/cart/items', { productId: 'p_tomato', quantity: '0' });
  }, 20000);

  it('a free-item code takes ₹0 off and brings a gift; the order carries it as a free line', async () => {
    await fill();
    const cart = (await ok('POST', '/cart/coupon', { code: 'FARM-FREEMINT' })).cart;
    expect(cart.couponDiscountPaise).toBe('0');
    expect(cart.freeItem).toMatchObject({ productId: 'p_mint', name: 'Mint', quantity: '1.000' });
    expect(cart.totalPaise).toBe(cart.subtotalPaise); // nothing came off the bill
    expect(couponState(cart).freeItem.name).toBe('Mint');

    const { order } = await place({ paymentMethod: 'COD' });
    const gift = order.items.find((i) => i.free);
    expect(gift).toMatchObject({ productId: 'p_mint', lineTotalPaise: '0', free: true });
    expect(reorderLines(order.items).map((i) => i.productId)).toEqual(['p_mutton']);
    // A cash order owes its whole total at the door — this read ₹0 when the field was missing.
    expect(order.paymentMethod).toBe('COD');
    expect(order.codDuePaise).toBe(order.totalPaise);
    expect(orderPaymentRow(order)).toEqual({ label: 'Pay at the door', paise: order.totalPaise });
  }, 20000);

  it('an order carries the fields the order screen reads (serialize.js orderCustomer)', async () => {
    const [o] = (await ok('GET', '/orders')).orders;
    for (const k of [
      'codDuePaise',
      'canCancel',
      'canRequestCancel',
      'canAddItems',
      'cancelRequested',
      'cancelReason',
      'deliveryOtp',
      'deliveredAt',
      'deliveryNote',
      'issues',
    ])
      expect(o, k).toHaveProperty(k);
    expect(o.status).toBe('CONFIRMED');
    expect(o.canAddItems).toBe(true);
    expect(o.canCancel).toBe(true);
    expect(o.canRequestCancel).toBe(false);
    expect(o.issues).toEqual([]);
  });

  it('cancelling says which thing happened, and it lands in the notification centre', async () => {
    const [o] = (await ok('GET', '/orders')).orders;
    const res = await ok('POST', `/orders/${o.id}/cancel`, {});
    expect(res).toMatchObject({ cancelled: true, requested: false });
    expect(res.order.status).toBe('CANCELLED');
    expect(res.order.canCancel).toBe(false);

    const feed = await ok('GET', '/notifications');
    expect(feed.notifications[0]).toMatchObject({ type: 'ORDER_CANCELLED', readAt: null });
    expect(feed.notifications.map((n) => n.type)).toContain('ORDER_PLACED');
    expect(feed.unread).toBe(feed.notifications.length);
    expect((await ok('GET', '/notifications/unread-count')).count).toBe(feed.unread);
    const one = await ok('POST', `/notifications/${feed.notifications[0].id}/read`, {});
    expect(one.notification.readAt).toBeTruthy();
    expect((await ok('POST', '/notifications/read-all', {})).updated).toBe(feed.unread - 1);
    expect((await ok('GET', '/notifications')).unread).toBe(0);
  }, 20000);

  it('once packing has begun, cancelling is a request (customer-orders.js)', async () => {
    await fill();
    const { order } = await place({ paymentMethod: 'COD' });
    mockState.orders.find((x) => x.id === order.id).status = 'PACKING';
    const packing = (await ok('GET', `/orders/${order.id}`)).order;
    expect(packing).toMatchObject({ canCancel: false, canRequestCancel: true, canAddItems: false });
    const res = await ok('POST', `/orders/${order.id}/cancel`, { reason: 'Changed my mind' });
    expect(res).toMatchObject({ cancelled: false, requested: true });
    expect(res.order).toMatchObject({
      status: 'PACKING',
      cancelRequested: true,
      canRequestCancel: false,
    });
  }, 20000);

  it('a payment that lands after the order was cancelled is orphaned, not "confirmed"', async () => {
    await fill();
    const res = await place({ useWallet: false });
    expect(res.order.status).toBe('PENDING_PAYMENT');
    expect(orderPaymentRow(res.order).label).toBe('To pay');
    await ok('POST', `/orders/${res.order.id}/cancel`, {});

    const before = Number((await ok('GET', '/wallet')).balancePaise);
    const v = await ok('POST', '/payments/verify', {
      paymentId: res.paymentIntent.paymentId,
      success: true,
    });
    expect(v).toMatchObject({ status: 'CAPTURED', orphaned: true });
    expect(v.order.status).toBe('CANCELLED');
    // The money is in the wallet, and the answer says how much is there now.
    expect(Number(v.walletBalancePaise)).toBe(before + Number(res.order.gatewayAmountPaise));
    const outcome = verifyOutcome(v, res.order);
    expect(outcome.placed).toBe(false);
    expect(outcome.walletBalancePaise).toBe(v.walletBalancePaise);

    // Asked again (the app's verify arriving after the webhook), it says the same thing.
    const again = await ok('POST', '/payments/verify', {
      paymentId: res.paymentIntent.paymentId,
      success: true,
    });
    expect(again).toMatchObject({ duplicate: true, orphaned: true });
    expect(again.order.status).toBe('CANCELLED');
    expect(verifyOutcome(again, res.order).placed).toBe(false);
    // …and credits nothing a second time.
    expect(again.walletBalancePaise).toBe(v.walletBalancePaise);
  }, 20000);

  it('a normal payment confirms the order, and a repeat answer still carries it', async () => {
    await fill();
    const res = await place({ useWallet: false });
    const v = await ok('POST', '/payments/verify', {
      paymentId: res.paymentIntent.paymentId,
      success: true,
    });
    expect(v.order.status).toBe('CONFIRMED');
    expect(v.orphaned).toBeUndefined();
    expect(verifyOutcome(v, res.order).placed).toBe(true);
    expect(orderPaymentRow(v.order).label).toBe('Paid via Razorpay');
    const again = await ok('POST', '/payments/verify', {
      paymentId: res.paymentIntent.paymentId,
      success: true,
    });
    expect(again.duplicate).toBe(true);
    expect(again.order.status).toBe('CONFIRMED');
    expect(verifyOutcome(again, res.order).placed).toBe(true);
  }, 20000);

  it('adding to a cash order grows what is owed at the door, and says by how much', async () => {
    await fill();
    const { order } = await place({ paymentMethod: 'COD' });
    const res = await ok('POST', `/orders/${order.id}/add-items`, {
      items: [{ productId: 'p_mint', quantity: 2 }],
    });
    expect(res.paymentIntent).toBeNull();
    expect(res.addedPaise).toBe('3000');
    expect(Number(res.order.codDuePaise)).toBe(Number(order.codDuePaise) + 3000);
    expect(itemsAddedCopy(res).message).toBe('₹30 more to pay at the door.');
    expect(res.order.items.map((i) => i.productId)).toContain('p_mint');
  }, 20000);

  it('adding to a prepaid order attaches the items only once the difference is paid', async () => {
    await fill();
    const placed = await place({ useWallet: false });
    await ok('POST', '/payments/verify', {
      paymentId: placed.paymentIntent.paymentId,
      success: true,
    });
    const add = await ok('POST', `/orders/${placed.order.id}/add-items`, {
      items: [{ productId: 'p_mint', quantity: 1 }],
    });
    expect(add.paymentIntent.amountPaise).toBe('1500');
    expect(add.order.items.map((i) => i.productId)).not.toContain('p_mint'); // not yet
    const v = await ok('POST', '/payments/verify', {
      paymentId: add.paymentIntent.paymentId,
      success: true,
    });
    expect(verifyOutcome(v).placed).toBe(true);
    expect(v.order.items.map((i) => i.productId)).toContain('p_mint');
    expect(Number(v.order.totalPaise)).toBe(Number(placed.order.totalPaise) + 1500);
  }, 20000);

  it('a payment for added items that lands after the order moved on is orphaned, not "added"', async () => {
    await fill();
    const placed = await place({ useWallet: false });
    await ok('POST', '/payments/verify', {
      paymentId: placed.paymentIntent.paymentId,
      success: true,
    });
    const add = await ok('POST', `/orders/${placed.order.id}/add-items`, {
      items: [{ productId: 'p_mint', quantity: 1 }],
    });
    // The packing bench picks the order up while the payment sheet is still open.
    mockState.orders.find((x) => x.id === placed.order.id).status = 'PACKING';
    const before = Number((await ok('GET', '/wallet')).balancePaise);
    const v = await ok('POST', '/payments/verify', {
      paymentId: add.paymentIntent.paymentId,
      success: true,
    });
    expect(v.orphaned).toBe(true);
    expect(v.order.items.map((i) => i.productId)).not.toContain('p_mint');
    expect(Number(v.walletBalancePaise)).toBe(before + 1500);
    const outcome = verifyOutcome(v);
    expect(outcome.placed).toBe(false);
    expect(itemsNotAddedCopy(outcome).message).toMatch(/in your wallet\. Wallet balance ₹/);
  }, 20000);

  it('refuses to add to an order that is past the point of changes', async () => {
    const packing = mockState.orders.find((x) => x.status === 'PACKING');
    const r = await handle(
      'POST',
      `/orders/${packing.id}/add-items`,
      { items: [{ productId: 'p_mint', quantity: 1 }] },
      H,
    );
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('NOT_EDITABLE');
  });
});
