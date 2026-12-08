/**
 * Rapture7 App Build List rows 4 and 5 (9 Dec 2026).
 *   Row 4 — reusable bags: the packer's count, the driver's "handed over / collected back" at the
 *           door, a household's balance, the admin Bags page and its audited correction, the
 *           customer's own "bags with you".
 *   Row 5 — a reason from the list on every refund or replacement, stored against the order; and
 *           on-time stored at the door as "delivered by the window's END" (early is on time).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { getOrder, listCommunities, updatePaymentSettings } = await import('../src/store.js');
const { _memoryTrail } = await import('../src/lib/audit.js');
const { listEvents } = await import('../src/lib/events.js');
const { getOps, listOps } = await import('../src/ops-store.js');
const { computeOnTime, onTimeOf } = await import('../src/lib/delivery-timing.js');
const { communityWindows } = await import('../src/lib/windows.js');
const { istInstantMs, todayISO } = await import('../src/lib/dates.js');
const { roleMayAccess } = await import('../src/routes/admin/auth.js');

beforeAll(() =>
  updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000, deliveryOtpEnabled: true }),
);

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
async function signIn(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
async function shopper() {
  const mobile = `93482${String(++seq).padStart(5, '0')}`;
  const token = await signIn(mobile);
  const me = await request(app).get('/api/v1/me').set(auth(token));
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${700 + seq}`, floor: '7' });
  return { token, mobile, id: me.body.customer.id, addressId: a.body.address.id };
}
async function order(s, extra = {}) {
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
      ...extra,
    });
  if (!o.body.order) throw new Error(`order not placed: ${JSON.stringify(o.body)}`);
  return o.body.order;
}
const setStatus = (id, status, body = {}) =>
  request(app)
    .patch(`${A}/orders/${id}/status`)
    .send({ status, ...body });
/** Packing → out → delivered at the door with the code, the cash and the bags. */
async function deliver(id, bags = {}) {
  await setStatus(id, 'PACKING');
  await setStatus(id, 'OUT_FOR_DELIVERY');
  const raw = getOrder(id);
  const due = (await request(app).get(`${A}/orders/${id}`)).body.order.codDuePaise;
  return request(app)
    .post(`${A}/orders/${id}/deliver`)
    .send({
      ...(raw.deliveryOtp ? { otp: raw.deliveryOtp } : {}),
      ...(Number(due) > 0 ? { collectedPaise: Number(due) } : {}),
      ...bags,
    });
}

describe('row 4 — reusable bags', () => {
  it('the packer counts the bags; the driver counts handed over and collected back', async () => {
    const s = await shopper();
    const o = await order(s);
    await setStatus(o.id, 'PACKING');
    const packed = await request(app).post(`${A}/orders/${o.id}/bags`).send({ packed: 2 });
    expect(packed.status).toBe(200);
    expect(packed.body.order.bags.packed).toBe(2);
    // Handed over / collected back describe a door that was reached.
    const early = await request(app).post(`${A}/orders/${o.id}/bags`).send({ out: 2 });
    expect(early.status).toBe(409);
    expect((await request(app).post(`${A}/orders/${o.id}/bags`).send({})).status).toBe(422);
    expect((await request(app).post(`${A}/orders/${o.id}/bags`).send({ packed: 21 })).status).toBe(
      422,
    );

    const d = await deliver(o.id, { bagsOut: 2, bagsReturned: 0 });
    expect(d.status).toBe(200);
    expect(d.body.order.bags).toMatchObject({ packed: 2, out: 2, returned: 0 });
    expect(d.body.order.householdBagsHeld).toBe(2);
    // The delivered event carries what came back at the door, and the stored on-time answer.
    const ev = listEvents({ name: 'order_delivered' }).find((e) => e.props.order_id === o.id);
    expect(ev.props.bags_returned).toBe(0);
    expect(ev.props.on_time).toBe(onTimeOf(getOrder(o.id)));
    expect(getOps('deliveryTiming', o.id)).toMatchObject({ orderId: o.id });
    expect(listEvents({ name: 'bag_count_recorded' }).some((e) => e.props.order_id === o.id)).toBe(
      true,
    );

    // The customer sees only their own count.
    const mine = await request(app).get('/api/v1/me/bags').set(auth(s.token));
    expect(mine.body).toEqual({ enabled: true, withYou: 2 });

    // Next delivery: one out, two back → one with them.
    const o2 = await order(s);
    const d2 = await deliver(o2.id, { bagsOut: 1, bagsReturned: 2 });
    expect(d2.body.order.householdBagsHeld).toBe(1);
    expect((await request(app).get('/api/v1/me/bags').set(auth(s.token))).body.withYou).toBe(1);

    // The admin page lists them, with their community and last delivery.
    const page = await request(app).get(`${A}/bags`);
    const row = page.body.households.find((h) => h.customerKey === s.id);
    expect(row).toMatchObject({ held: 1, out: 3, returned: 2 });
    expect(row.communityName).toBeTruthy();
    expect(row.lastOrderNumber).toBeTruthy();
    expect(page.body.byCommunity.length).toBeGreaterThan(0);
  });

  it('an admin corrects a count with a note, audited; a delivery without bag numbers still works', async () => {
    const s = await shopper();
    const o = await order(s);
    // An old staff app sends no bag numbers: the delivery still goes through, nothing recorded.
    const d = await deliver(o.id);
    expect(d.status).toBe(200);
    expect(d.body.order.bags).toBeNull();

    const noNote = await request(app).post(`${A}/bags/${s.id}/correct`).send({ count: 3 });
    expect(noNote.status).toBe(422);
    const before = _memoryTrail.length;
    const fix = await request(app)
      .post(`${A}/bags/${s.id}/correct`)
      .send({ count: 3, note: 'Counted at the gate on Sunday' });
    expect(fix.status).toBe(200);
    expect(fix.body).toMatchObject({ from: 0, to: 3, delta: 3 });
    expect(_memoryTrail.length).toBe(before + 1);
    expect(_memoryTrail.at(-1)).toMatchObject({ action: 'BAGS_CORRECTED', target: s.id });
    expect((await request(app).get('/api/v1/me/bags').set(auth(s.token))).body.withYou).toBe(3);
    // Saved again unchanged: nothing written.
    const again = await request(app)
      .post(`${A}/bags/${s.id}/correct`)
      .send({ count: 3, note: 'Counted at the gate on Sunday' });
    expect(again.body.unchanged).toBe(true);
    expect(_memoryTrail.length).toBe(before + 1);
    expect(
      (await request(app).post(`${A}/bags/nobody_here/correct`).send({ count: 1, note: 'abc' }))
        .status,
    ).toBe(404);
  });

  it('who may: the agency reads the page, nobody below admin corrects, the board counts', () => {
    expect(roleMayAccess('VIEWER', '/bags', 'GET')).toBe(true);
    expect(roleMayAccess('VIEWER', '/bags/x/correct', 'POST')).toBe(false);
    expect(roleMayAccess('FULFILMENT', '/bags/x/correct', 'POST')).toBe(false);
    expect(roleMayAccess('FULFILMENT', '/bags', 'GET')).toBe(false);
    expect(roleMayAccess('ADMIN', '/bags/x/correct', 'POST')).toBe(true);
    expect(roleMayAccess('FULFILMENT', '/orders/o1/bags', 'POST')).toBe(true);
    expect(roleMayAccess('FULFILMENT', '/orders/options', 'GET')).toBe(true);
    expect(roleMayAccess('VIEWER', '/orders/o1/bags', 'POST')).toBe(false);
  });

  it('switched off: the stepper route refuses, the customer is told nothing', async () => {
    const s = await shopper();
    const o = await order(s);
    await request(app).put(`${A}/business/settings/bags`).send({ enabled: false });
    try {
      expect(
        (await request(app).post(`${A}/orders/${o.id}/bags`).send({ packed: 1 })).body.error.code,
      ).toBe('BAGS_OFF');
      expect((await request(app).get('/api/v1/me/bags').set(auth(s.token))).body).toEqual({
        enabled: false,
        withYou: 0,
      });
      const opts = await request(app).get(`${A}/orders/options`);
      expect(opts.body.bags.enabled).toBe(false);
    } finally {
      await request(app).put(`${A}/business/settings/bags`).send({ enabled: true });
    }
    expect(
      (await request(app).put(`${A}/business/settings/bags`).send({ defaultPerOrder: 99 })).status,
    ).toBe(422);
  });
});

describe('row 5 — a reason on every refund or replacement', () => {
  it('a cancel without a reason cancels nothing; with one, the reason is kept on the order', async () => {
    const s = await shopper();
    const o = await order(s);
    const none = await setStatus(o.id, 'CANCELLED');
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('REFUND_REASON_REQUIRED');
    expect(getOrder(o.id).status).not.toBe('CANCELLED');
    const other = await setStatus(o.id, 'CANCELLED', { refundReason: { reason: 'OTHER' } });
    expect(other.body.error.code).toBe('REFUND_NOTE_REQUIRED');
    const bogus = await setStatus(o.id, 'CANCELLED', { refundReason: { reason: 'MADE_UP' } });
    expect(bogus.body.error.code).toBe('REFUND_REASON_INVALID');
    const ok = await setStatus(o.id, 'CANCELLED', {
      refundReason: { reason: 'WE_CANCELLED', note: 'Van broke down' },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.order.refundReasons[0]).toMatchObject({
      reason: 'WE_CANCELLED',
      reasonLabel: 'Cancelled by us',
      note: 'Van broke down',
      kind: 'CANCEL',
    });
    // The customer drawer shows it too.
    const cust = await request(app).get(`${A}/customers/${s.id}`);
    expect(cust.body.refundReasons.some((r) => r.orderId === o.id)).toBe(true);
  });

  it('a bulk cancel asks once for the batch', async () => {
    const s = await shopper();
    const o = await order(s);
    const none = await request(app)
      .post(`${A}/orders/advance`)
      .send({ orderIds: [o.id], status: 'CANCELLED' });
    expect(none.status).toBe(422);
    const ok = await request(app)
      .post(`${A}/orders/advance`)
      .send({ orderIds: [o.id], status: 'CANCELLED', refundReason: { reason: 'PAYMENT_PROBLEM' } });
    expect(ok.body.count).toBe(1);
    expect(listOps('refundReason').find((r) => r.orderId === o.id)?.reason).toBe('PAYMENT_PROBLEM');
  });

  it('a wallet credit marked as a refund needs a reason and an order of theirs', async () => {
    const s = await shopper();
    const other = await shopper();
    const o = await order(s);
    const theirs = await order(other);
    const wallet = (body) => request(app).post(`${A}/customers/${s.id}/wallet`).send(body);
    const base = { direction: 'CREDIT', amountPaise: 2000, reason: 'Sorry about the tomatoes' };
    expect((await wallet({ ...base, refund: { orderId: o.id } })).status).toBe(422);
    expect(
      (await wallet({ ...base, refund: { reason: 'DAMAGED', orderId: theirs.id } })).body.error
        .code,
    ).toBe('ORDER_NOT_THEIRS');
    expect(
      (await wallet({ ...base, direction: 'DEBIT', refund: { reason: 'DAMAGED' } })).status,
    ).toBe(422);
    const ok = await wallet({ ...base, refund: { reason: 'DAMAGED', orderId: o.id } });
    expect(ok.status).toBe(201);
    expect(ok.body.account.refundReasons[0]).toMatchObject({
      kind: 'WALLET_CREDIT',
      reason: 'DAMAGED',
      amountPaise: '2000',
      orderId: o.id,
    });
    const ev = listEvents({ name: 'order_refunded' }).find((e) => e.props.order_id === o.id);
    expect(ev.props).toMatchObject({ reason: 'DAMAGED', amount: 2000, kind: 'wallet_credit' });
    // Goodwill (not marked as a refund) still works as before, with no reason record.
    const n = listOps('refundReason').length;
    expect((await wallet(base)).status).toBe(201);
    expect(listOps('refundReason').length).toBe(n);
  });

  it('a complaint put right says how, and why; a replacement records the items', async () => {
    const s = await shopper();
    const o = await order(s);
    await deliver(o.id);
    const iss = await request(app)
      .post(`/api/v1/orders/${o.id}/issue`)
      .set(auth(s.token))
      .send({ reason: 'MISSING', note: 'No coriander in the bag' });
    expect(iss.status).toBe(201);
    const issueId = iss.body.issue.id;
    const answer = (body) =>
      request(app)
        .post(`${A}/orders/${o.id}/issues/${issueId}`)
        .send({ status: 'RESOLVED', resolution: 'Sending it tomorrow', ...body });
    expect((await answer({})).body.error.code).toBe('OUTCOME_REQUIRED');
    expect((await answer({ outcome: 'REPLACEMENT' })).body.error.code).toBe(
      'REFUND_REASON_REQUIRED',
    );
    expect(
      (await answer({ outcome: 'REPLACEMENT', refundReason: { reason: 'ITEM_MISSING' } })).body
        .error.code,
    ).toBe('ITEMS_REQUIRED');
    const ok = await answer({
      outcome: 'REPLACEMENT',
      refundReason: { reason: 'ITEM_MISSING' },
      items: [{ name: 'Coriander', quantity: '1 bunch' }],
    });
    expect(ok.status).toBe(200);
    const rec = ok.body.order.refundReasons.find((r) => r.issueId === issueId);
    expect(rec).toMatchObject({ kind: 'REPLACEMENT', reason: 'ITEM_MISSING', amountPaise: null });
    expect(rec.items).toEqual([{ name: 'Coriander', quantity: '1 bunch' }]);
    const ev = listEvents({ name: 'order_refunded' }).find((e) => e.props.order_id === o.id);
    expect(ev.props).toMatchObject({ reason: 'ITEM_MISSING', kind: 'replacement' });
    // A decline needs no reason.
    const iss2 = await request(app)
      .post(`/api/v1/orders/${o.id}/issue`)
      .set(auth(s.token))
      .send({ reason: 'QUALITY', note: 'Soft tomatoes' });
    const dec = await request(app)
      .post(`${A}/orders/${o.id}/issues/${iss2.body.issue.id}`)
      .send({ status: 'DECLINED', resolution: 'Looked fine in the photo' });
    expect(dec.status).toBe(200);
  });

  it('the reasons list is editable, but a used key cannot be deleted; the report counts by reason', async () => {
    const opts = await request(app).get(`${A}/orders/options`);
    expect(opts.body.refundReasons.map((r) => r.key)).toContain('DAMAGED');
    const cur = (await request(app).get(`${A}/business/settings/refundReasons`)).body.settings
      .options;
    const without = cur.filter((o) => o.key !== 'DAMAGED');
    const r = await request(app)
      .put(`${A}/business/settings/refundReasons`)
      .send({ options: without });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('REASON_IN_USE');
    const relabel = cur.map((o) => (o.key === 'DAMAGED' ? { ...o, label: 'Damaged or bad' } : o));
    expect(
      (await request(app).put(`${A}/business/settings/refundReasons`).send({ options: relabel }))
        .status,
    ).toBe(200);
    await request(app).put(`${A}/business/settings/refundReasons`).send({ options: cur });

    const rep = await request(app).get(`${A}/report/weekly?week=${todayISO()}`);
    const row = rep.body.refunds.reasons.byReason.find((x) => x.reason === 'DAMAGED');
    expect(row.count).toBeGreaterThan(0);
    expect(row.label).toBe('Damaged / poor quality');
    const xlsx = await request(app).get(`${A}/report/weekly.xlsx?week=${todayISO()}`);
    expect(xlsx.status).toBe(200);
  });
});

describe('row 5 — on time means by the end of the window', () => {
  const c = listCommunities()[0];
  const w = communityWindows(c)[0];
  const day = '2026-12-10';
  const at = (hhmm, plusMin = 0) =>
    new Date(istInstantMs(day, hhmm) + plusMin * 60000).toISOString();
  const o = (deliveredAt) => ({
    id: 'x',
    status: 'DELIVERED',
    deliveryDate: day,
    window: w.key,
    address: { communityId: c.id },
    deliveredAt,
  });
  it('early counts as on time, the last minute counts, a minute after does not', () => {
    expect(computeOnTime(o(at(w.start, -30)))).toBe(true);
    expect(computeOnTime(o(at(w.end)))).toBe(true);
    expect(computeOnTime(o(at(w.end, 1)))).toBe(false);
    expect(computeOnTime({ ...o(at(w.end)), window: 'NO_SUCH' })).toBeNull();
    expect(computeOnTime({ ...o(null) })).toBeNull();
  });
});
