/**
 * The sweep of 8 Dec 2026 — the server half. Not tracker rows: the same KINDS of mistake the
 * tracker of 4 Dec turned up, looked for everywhere else. One group per kind:
 *   A  the second branch of an answer says less than the first (payment answered twice, a staff
 *      cancel, "already on the list", a skipped order with no number);
 *   B  a field the app needs is missing or stale (category name and tint, a coupon's gift, a
 *      deleted coupon in the basket);
 *   C  Save with nothing altered writes, audits and notifies as if something had changed;
 *   D  a downloaded file that does not say what it is for (date, words, period, privacy);
 *   E  stored codes shown as they are stored, and a retired setting refusing its own old value;
 *   F  an error that cannot name the field, or names a server setting to a customer;
 *   G  the buyer's price filed under a different run from the one on screen; page views using up
 *      the scheduled checks;
 *   H  an order answered to delivery staff with more of the customer than the list shows them;
 *   I  the first-orders report reading the whole order book once per attributed order.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings, patchOrder, getOrder } = await import('../src/store.js');
const { _memoryTrail } = await import('../src/lib/audit.js');
const { listEvents } = await import('../src/lib/events.js');
const { itemsSummary } = await import('../src/lib/notify.js');
const { dateStr, qtyStr, statusWords, paymentWords } = await import('../src/lib/invoice.js');
const { mayCheckTopup } = await import('../src/lib/reconcile.js');
const { acquisition } = await import('../src/lib/insights.js');
const { todayISO, addDaysISO } = await import('../src/lib/dates.js');
const { getOps, putOps } = await import('../src/ops-store.js');

const T0 = Date.now() - 1000;
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
async function signIn(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
async function shopper() {
  const mobile = `93481${String(++seq).padStart(5, '0')}`;
  const token = await signIn(mobile);
  const me = await request(app).get('/api/v1/me').set(auth(token));
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${800 + seq}`, floor: '8' });
  return { token, mobile, id: me.body.customer.id, addressId: a.body.address.id };
}
async function fillCart(s) {
  const { body: cat } = await request(app).get(`${A}/products`);
  for (const p of cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE')) {
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(s.token))
      .send({ productId: p.id, quantity: 3 });
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    if (cart.body.cart?.meetsMinimum) break;
  }
}
/** Places an order. Cash on delivery unless `extra.paymentMethod` says otherwise. */
async function order(s, extra = {}) {
  await fillCart(s);
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${s.addressId}`)
    .set(auth(s.token));
  const win = w.body.windows.find((x) => x.isOpen);
  return request(app)
    .post('/api/v1/orders')
    .set(auth(s.token))
    .send({
      addressId: s.addressId,
      deliveryDate: win.date,
      window: win.window,
      paymentMethod: 'COD',
      ...extra,
    });
}
const verify = (s, paymentId) =>
  request(app)
    .post('/api/v1/payments/verify')
    .set(auth(s.token))
    .send({ paymentId, success: true });
/** An order paid online, the payment captured. */
async function paidOrder(s) {
  const o = await order(s, { paymentMethod: 'PREPAID' });
  if (!o.body.paymentIntent) throw new Error(`no payment intent: ${JSON.stringify(o.body)}`);
  const v = await verify(s, o.body.paymentIntent.paymentId);
  return { id: o.body.order.id, paymentId: o.body.paymentIntent.paymentId, verified: v.body };
}
const setStatus = (id, status, headers = {}) =>
  request(app)
    .patch(`${A}/orders/${id}/status`)
    .set(headers)
    .send({
      status,
      reason: 'sweep',
      ...(status === 'CANCELLED' ? { refundReason: { reason: 'WE_CANCELLED' } } : {}),
    });
const notesOf = async (s) =>
  (await request(app).get('/api/v1/notifications').set(auth(s.token))).body.notifications || [];
const asBuffer = (req) =>
  req.buffer(true).parse((res, cb) => {
    const chunks = [];
    res.on('data', (d) => chunks.push(d));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
async function sheetText(buf) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const out = [];
  wb.eachSheet((ws) =>
    ws.eachRow((row) => out.push(row.values.filter((v) => v != null).join(' | '))),
  );
  return out;
}
const audited = (action) => _memoryTrail.filter((a) => a.action === action).length;
const evs = (name, cid) =>
  listEvents({ fromMs: T0, name }).filter((e) => !cid || e.customerId === cid);

beforeAll(() =>
  updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000, deliveryOtpEnabled: true }),
);

describe('A. the second branch says what the first says', () => {
  it('a paid order answered a second time still carries the order', async () => {
    const s = await shopper();
    const p = await paidOrder(s);
    expect(p.verified.status).toBe('CAPTURED');
    expect(p.verified.order?.id).toBe(p.id);

    const again = await verify(s, p.paymentId);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.order?.id).toBe(p.id);
    expect(again.body.order.status).toBe(p.verified.order.status);
    expect(again.body.orphaned).toBeUndefined();
  });

  it('money that arrived after the order was cancelled says so both times', async () => {
    const s = await shopper();
    const o = await order(s, { paymentMethod: 'PREPAID' });
    const paymentId = o.body.paymentIntent.paymentId;
    // Cancelled while the payment sheet was still open.
    patchOrder(o.body.order.id, (x) => {
      x.status = 'CANCELLED';
    });
    const first = await verify(s, paymentId);
    expect(first.body.orphaned).toBe(true);
    expect(Number(first.body.walletBalancePaise)).toBeGreaterThan(0);

    const again = await verify(s, paymentId);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.orphaned).toBe(true);
    expect(again.body.walletBalancePaise).toBe(first.body.walletBalancePaise);
    expect(again.body.order?.status).toBe('CANCELLED');
  });

  it('a cancel by staff tells the customer about the refund, as their own cancel does', async () => {
    const s = await shopper();
    const p = await paidOrder(s);
    const total = Number(getOrder(p.id).totalPaise);
    const r = await setStatus(p.id, 'CANCELLED');
    expect(r.status).toBe(200);
    const notes = await notesOf(s);
    const cancelled = notes.find((n) => n.type === 'ORDER_CANCELLED');
    expect(cancelled.body).toContain('will be refunded');
    expect(Number(cancelled.data.refundPaise)).toBe(total);
    expect(notes.some((n) => n.type === 'REFUND_INITIATED')).toBe(true);
  });

  it('"before packing" is said only when it was before packing', async () => {
    const early = await shopper();
    const a = await order(early);
    await setStatus(a.body.order.id, 'CANCELLED');
    expect((await notesOf(early)).find((n) => n.type === 'ORDER_CANCELLED').body).toContain(
      'before packing',
    );

    const late = await shopper();
    const b = await order(late);
    await setStatus(b.body.order.id, 'PACKING');
    patchOrder(b.body.order.id, (x) => {
      x.cancelRequested = true;
    });
    const decided = await request(app)
      .post(`${A}/orders/${b.body.order.id}/cancel-decision`)
      .send({ decision: 'APPROVE' });
    expect(decided.status).toBe(200);
    const note = (await notesOf(late)).find((n) => n.type === 'ORDER_CANCELLED');
    expect(note.body).toContain('was cancelled');
    expect(note.body).not.toContain('before packing');
  });

  it('asking for a community that is already on the list counts as a vote — once', async () => {
    const first = await shopper();
    const name = `Sweep Heights ${Date.now()}`;
    const made = await request(app)
      .post('/api/v1/growth/community-requests')
      .set(auth(first.token))
      .send({ name, area: 'Kokapet', pincode: '500075' });
    expect(made.status).toBeLessThan(300);
    // The team approves it, so it is on the list everyone sees.
    const approved = await request(app)
      .patch(`${A}/growth/waitlist/${made.body.community.id}`)
      .send({ status: 'WAITLIST' });
    expect(approved.body.community.status).toBe('WAITLIST');

    const second = await shopper();
    const ask = () =>
      request(app)
        .post('/api/v1/growth/community-requests')
        .set(auth(second.token))
        .send({ name, area: 'Kokapet', pincode: '500075' });
    const joined = await ask();
    expect(joined.body.existing).toBe(true);
    expect(evs('waitlist_vote', second.id)).toHaveLength(1);
    // Asking again is not a second vote.
    expect((await ask()).body.existing).toBe(true);
    expect(evs('waitlist_vote', second.id)).toHaveLength(1);
  });

  it('every order a bulk move skipped is named, whatever the reason', async () => {
    const s = await shopper();
    const o = await order(s);
    const id = o.body.order.id;
    const r = await request(app)
      .post(`${A}/orders/advance`)
      .send({ orderIds: [id, 'ord_sweep_missing'], status: 'OUT_FOR_DELIVERY' });
    expect(r.status).toBe(200);
    expect(r.body.count).toBe(0);
    const mine = r.body.skipped.find((x) => x.id === id);
    expect(mine.reason).toBe('INVALID_TRANSITION');
    expect(mine.orderNumber).toBe(o.body.order.orderNumber);
    for (const entry of r.body.skipped) expect(entry).toHaveProperty('orderNumber');
  });
});

describe('B. the field the app needs is there, and current', () => {
  it('a renamed, re-coloured category reaches the catalogue at once', async () => {
    const before = await request(app).get('/api/v1/catalog'); // anything cached is cached now
    const p = before.body.products.find((x) => x.categoryId && x.categoryName);
    const was = { name: p.categoryName, tint: p.tint };
    const tint = was.tint === 'lilac' ? 'peach' : 'lilac';
    const saved = await request(app)
      .patch(`${A}/categories/${p.categoryId}`)
      .send({ name: 'Sweep Greens', tint });
    expect(saved.status).toBe(200);
    try {
      const after = await request(app).get(`/api/v1/catalog/${p.id}`);
      expect(after.body.product.categoryName).toBe('Sweep Greens');
      expect(after.body.product.tint).toBe(tint);

      // The basket takes its colour from the category too.
      const s = await shopper();
      await request(app)
        .put('/api/v1/cart/items')
        .set(auth(s.token))
        .send({ productId: p.id, quantity: Number(p.increment) || 1 });
      const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
      expect(cart.body.cart.items.find((i) => i.productId === p.id).tint).toBe(tint);
    } finally {
      await request(app).patch(`${A}/categories/${p.categoryId}`).send(was);
    }
  });

  it("a coupon's free gift is marked free on the customer's order", async () => {
    const { body: cat } = await request(app).get(`${A}/products`);
    const gift = cat.products.find(
      (x) =>
        x.isActive !== false &&
        (x.availability || 'AVAILABLE') === 'AVAILABLE' &&
        Number(x.increment) > 0,
    );
    const made = await request(app)
      .post(`${A}/coupons`)
      .send({ code: 'SWEEPGIFT', label: 'A free gift', type: 'FREE_ITEM', freeProductId: gift.id });
    expect(made.status).toBe(201);
    const s = await shopper();
    await fillCart(s);
    const applied = await request(app)
      .post('/api/v1/cart/coupon')
      .set(auth(s.token))
      .send({ code: 'SWEEPGIFT' });
    expect(applied.status).toBe(200);
    const o = await order(s);
    expect(o.status).toBe(201);
    const seen = await request(app).get(`/api/v1/orders/${o.body.order.id}`).set(auth(s.token));
    const free = seen.body.order.items.filter((i) => i.free === true);
    expect(free).toHaveLength(1);
    expect(free[0].productId).toBe(gift.id);
    // Lines the customer chose carry no such mark.
    expect(seen.body.order.items.some((i) => i.free === undefined)).toBe(true);
  });

  it('a coupon deleted after it was applied is still shown, with why it is refused', async () => {
    await request(app)
      .post(`${A}/coupons`)
      .send({ code: 'SWEEPGONE', label: '₹50 off', type: 'FLAT', valuePaise: 5000 });
    const s = await shopper();
    await fillCart(s);
    const applied = await request(app)
      .post('/api/v1/cart/coupon')
      .set(auth(s.token))
      .send({ code: 'SWEEPGONE' });
    expect(applied.status).toBe(200);
    const gone = await request(app).delete(`${A}/coupons/SWEEPGONE`);
    expect(gone.status).toBeLessThan(300);

    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    const c = cart.body.cart.coupon;
    expect(c?.code).toBe('SWEEPGONE');
    expect(c.error).toBeTruthy();
    expect(Number(c.discountPaise)).toBe(0);
    expect(Number(cart.body.cart.couponDiscountPaise || 0)).toBe(0);
  });
});

describe('C. Save with nothing altered changes nothing', () => {
  it('a category saved as it stands is not an edit', async () => {
    const { body } = await request(app).get(`${A}/categories`);
    const c = (body.categories || body)[0];
    const before = audited('CATEGORY_UPDATED');
    const same = await request(app)
      .patch(`${A}/categories/${c.id}`)
      .send({ name: c.name, tint: c.tint ?? null });
    expect(same.status).toBe(200);
    expect(same.body.unchanged).toBe(true);
    expect(same.body.category.name).toBe(c.name);
    expect(audited('CATEGORY_UPDATED')).toBe(before);
  });

  it('a second request to delete an account leaves the first one standing', async () => {
    const s = await shopper();
    const first = await request(app)
      .post(`${A}/customers/${s.id}/deletion`)
      .send({ reason: 'Asked on the phone' });
    expect(first.status).toBe(200);
    expect(first.body.scheduled).toBe(true);
    const before = audited('CUSTOMER_DELETION_SCHEDULED');

    const again = await request(app)
      .post(`${A}/customers/${s.id}/deletion`)
      .send({ reason: 'Asked again by email' });
    expect(again.status).toBe(200);
    expect(again.body.unchanged).toBe(true);
    expect(again.body.deleteAfter).toBe(first.body.deleteAfter);
    expect(audited('CUSTOMER_DELETION_SCHEDULED')).toBe(before);
  });

  it('an alert already done keeps who closed it and their note', async () => {
    const s = await shopper();
    const o = await order(s);
    patchOrder(o.body.order.id, (x) => {
      x.status = 'DELIVERED';
      x.deliveredAt = new Date().toISOString();
    });
    const issue = await request(app)
      .post(`/api/v1/orders/${o.body.order.id}/issue`)
      .set(auth(s.token))
      .send({ reason: 'WRONG_ITEM', note: 'Sweep: beans for peas.' });
    expect(issue.status).toBe(201);
    const open = await request(app).get(`${A}/alerts?status=open`);
    const alert = open.body.alerts.find((x) => x.data?.issueId === issue.body.issue.id);
    const first = await request(app)
      .post(`${A}/alerts/${alert.id}/done`)
      .send({ note: 'Called her, sent peas.' });
    expect(first.status).toBe(200);
    const before = audited('ALERT_MARKED_DONE');

    const again = await request(app)
      .post(`${A}/alerts/${alert.id}/done`)
      .send({ note: 'a second tap' });
    expect(again.status).toBe(200);
    expect(again.body.unchanged).toBe(true);
    expect(JSON.stringify(again.body.alert)).toContain('Called her, sent peas.');
    expect(JSON.stringify(again.body.alert)).not.toContain('a second tap');
    expect(audited('ALERT_MARKED_DONE')).toBe(before);

    // The same answer to the complaint, sent twice, reaches the customer once.
    const answer = () =>
      request(app)
        .post(`${A}/orders/${o.body.order.id}/issues/${issue.body.issue.id}`)
        .send({
          status: 'RESOLVED',
          resolution: 'Peas are on the way.',
          outcome: 'REPLACEMENT',
          refundReason: { reason: 'ITEM_MISSING' },
          items: [{ name: 'Peas', quantity: '250 g' }],
        });
    expect((await answer()).status).toBe(200);
    const told = (await notesOf(s)).filter((n) => n.type === 'COMPLAINT_REPLY').length;
    expect(told).toBe(1);
    const twice = await answer();
    expect(twice.body.unchanged).toBe(true);
    expect(twice.body.issue.status).toBe('RESOLVED');
    expect((await notesOf(s)).filter((n) => n.type === 'COMPLAINT_REPLY')).toHaveLength(told);
  });

  it('charges, settings and an expense saved untouched write nothing to the trail', async () => {
    const charges = await request(app).get(`${A}/charges`);
    const c0 = audited('CHARGES_UPDATED');
    const all = _memoryTrail.length;
    const same = await request(app)
      .put(`${A}/charges`)
      .send({ minOrderValuePaise: Number(charges.body.minOrderValuePaise) });
    expect(same.status).toBe(200);
    expect(same.body.unchanged).toBe(true);
    expect(audited('CHARGES_UPDATED')).toBe(c0);
    expect(_memoryTrail.length).toBe(all);

    const cur = await request(app).get(`${A}/business/settings/appNudges`);
    const s0 = audited('SETTINGS_CHANGED');
    const kept = await request(app).put(`${A}/business/settings/appNudges`).send(cur.body.settings);
    expect(kept.status).toBe(200);
    expect(kept.body.unchanged).toBe(true);
    expect(audited('SETTINGS_CHANGED')).toBe(s0);

    const made = await request(app).post(`${A}/finance/expenses`).send({
      date: todayISO(),
      category: 'FUEL',
      kind: 'VARIABLE',
      amountPaise: 120000,
      vendor: 'Sweep Petrol',
    });
    expect(made.status).toBeLessThan(300);
    const e0 = audited('EXPENSE_UPDATED');
    const untouched = await request(app)
      .patch(`${A}/finance/expenses/${made.body.expense.id}`)
      .send({ amountPaise: 120000, vendor: 'Sweep Petrol' });
    expect(untouched.status).toBe(200);
    expect(untouched.body.unchanged).toBe(true);
    expect(audited('EXPENSE_UPDATED')).toBe(e0);
    // A real change is still made, and still recorded.
    const real = await request(app)
      .patch(`${A}/finance/expenses/${made.body.expense.id}`)
      .send({ amountPaise: 130000 });
    expect(real.body.unchanged).toBeUndefined();
    expect(audited('EXPENSE_UPDATED')).toBe(e0 + 1);
  });

  it('a ticket set to the status it already has is not "updated"', async () => {
    const s = await shopper();
    const t = await request(app)
      .post('/api/v1/support/tickets')
      .set(auth(s.token))
      .send({ category: 'OTHER', message: 'Sweep: a question about my order.' });
    expect(t.status).toBeLessThan(300);
    const id = t.body.ticket.id;
    const seen = await request(app).get(`${A}/tickets/${id}`);
    const status = seen.body.ticket.status;
    const same = await request(app).patch(`${A}/tickets/${id}`).send({ status });
    expect(same.status).toBe(200);
    expect(same.body.unchanged).toBe(true);
    const after = await request(app).get(`${A}/tickets/${id}`);
    expect(after.body.ticket.updatedAt).toBe(seen.body.ticket.updatedAt);
  });
});

describe('D. a downloaded file says what it is for', () => {
  it('packing sheet and manifest carry the delivery date, and words not codes', async () => {
    const s = await shopper();
    const o = await order(s);
    expect(o.status).toBe(201);
    const before = audited('ORDERS_EXPORTED');
    for (const type of ['packing', 'manifest']) {
      const x = await asBuffer(request(app).get(`${A}/orders/export.xlsx?type=${type}`));
      expect(x.status).toBe(200);
      const rows = await sheetText(x.body);
      expect(rows[0].startsWith('Delivery date | Order')).toBe(true);
      const mine = rows.find((r) => r.includes(o.body.order.orderNumber));
      expect(mine).toMatch(/^[A-Z][a-z]{2} \d{1,2} [A-Z][a-z]{2} \d{4} \|/); // "Tue 8 Dec 2026"
      expect(mine).not.toMatch(/\b(MORNING|EVENING|AFTERNOON|CONFIRMED|KG|PIECE|BUNCH)\b/);
      if (type === 'manifest') expect(mine).toContain('Confirmed');
    }
    // Both downloads are in the trail by the time the files arrive.
    expect(audited('ORDERS_EXPORTED')).toBe(before + 2);

    const csv = await request(app).get(`${A}/orders/export.csv?type=packing`);
    expect(csv.text.split('\n')[0]).toMatch(/^"?Delivery date/);
  });

  it('the purchase list names the day, the community and India time', async () => {
    const s = await shopper();
    const o = await order(s);
    const full = getOrder(o.body.order.id);
    const x = await asBuffer(
      request(app).get(`${A}/procurement/export.xlsx?communityId=${full.address.communityId}`),
    );
    expect(x.status).toBe(200);
    const rows = await sheetText(x.body);
    const row = (label) => rows.find((r) => r.startsWith(`${label} |`)) || '';
    expect(row('Delivery day')).toMatch(/\d{4}-\d{2}-\d{2}/); // the run's own date, never blank
    expect(row('Community')).toContain(full.address.communityName);
    expect(row('Community')).not.toContain(full.address.communityId);
    expect(row('Generated')).toContain('IST');
    expect(row('Order statuses')).toContain('Confirmed');
    expect(row('Order statuses')).not.toContain('CONFIRMED');
  });

  it('the expenses file says which period it covers and when it was made', async () => {
    const today = todayISO();
    const x = await asBuffer(
      request(app).get(`${A}/finance/expenses/export.xlsx?from=${today}&to=${today}`),
    );
    expect(x.status).toBe(200);
    const rows = await sheetText(x.body);
    expect(rows.some((r) => r.startsWith('Period |'))).toBe(true);
    expect(rows.find((r) => r.startsWith('Downloaded on |'))).toContain('India time');
  });

  it('the weekly report file carries its privacy line', async () => {
    const x = await asBuffer(request(app).get(`${A}/report/weekly.xlsx?week=2026-11-04`));
    expect(x.status).toBe(200);
    const rows = await sheetText(x.body);
    expect(rows.find((r) => r.startsWith('Privacy |'))).toMatch(/no names, numbers or flats/);
  });

  it('an invoice prints India dates, unit words and how it was really paid', () => {
    // 19:30 UTC on the 7th is 01:00 on the 8th in India.
    expect(dateStr('2026-12-07T19:30:00.000Z')).toMatch(/08[ -]Dec[ -]2026/);
    expect(dateStr('2026-12-09')).toMatch(/09[ -]Dec[ -]2026/);
    expect(dateStr(null)).toBe(''); // not today's date
    expect(dateStr(undefined)).toBe('');
    expect(qtyStr(2, 'KG')).toBe('2 kg');
    expect(qtyStr(1, 'PIECE')).toBe('1 pc');
    expect(statusWords('OUT_FOR_DELIVERY')).toBe('Out for delivery');
    expect(paymentWords({ paymentMethod: 'COD' })).toBe('Cash on delivery');
    expect(paymentWords({ walletAppliedPaise: 45000, gatewayAmountPaise: 0 })).toBe(
      'Paid from wallet',
    );
    expect(paymentWords({ walletAppliedPaise: 10000, gatewayAmountPaise: 35000 })).toBe(
      'Wallet + paid online',
    );
    expect(paymentWords({ gatewayAmountPaise: 45000 })).toBe('Paid online');
  });
});

describe('E. words, not stored codes; a retired answer is not a new mistake', () => {
  it('a push lists "1 kg" and "2", never "1 KG" or "2 PIECE"', () => {
    const text = itemsSummary({
      items: [
        { name: 'Tomato', quantity: 1, unit: 'KG' },
        { name: 'Coconut', quantity: 2, unit: 'PIECE' },
        { name: 'Palak', quantity: 1, unit: 'BUNCH' },
      ],
    });
    expect(text).toBe('Tomato · 1 kg, Coconut · 2, Palak · 1 bunch');
  });

  it('an order whose "heard from" answer was since retired can still be given a promoter', async () => {
    const cur = (await request(app).get(`${A}/business/settings/sourceQuestion`)).body.settings;
    const options = cur.options || [];
    const withTemple = [...options, { key: 'SWEEPTEMPLE', label: 'Temple notice board' }];
    const on = await request(app)
      .put(`${A}/business/settings/sourceQuestion`)
      .send({ options: withTemple });
    expect(on.status).toBe(200);
    await request(app).post(`${A}/growth/promoters`).send({
      code: 'SWEEP5A',
      name: 'Sweep five',
      stall: 'Gate 1',
      mobile: '9876501234',
      communityId: 'com_avatar',
    });
    const s = await shopper();
    const o = await order(s, { heardFrom: 'SWEEPTEMPLE' });
    expect(o.status).toBe(201);
    const id = o.body.order.id;
    expect((await request(app).get(`${A}/orders/${id}/source`)).body.heardFromKey).toBe(
      'SWEEPTEMPLE',
    );
    // The answer is taken off the list…
    const off = await request(app).put(`${A}/business/settings/sourceQuestion`).send({ options });
    expect(off.status).toBe(200);

    // …and the form, which sends the stored answer back with the new promoter, is not refused.
    const fix = await request(app)
      .patch(`${A}/orders/${id}/source`)
      .send({ promoterCode: 'SWEEP5A', heardFrom: 'SWEEPTEMPLE' });
    expect(fix.status).toBe(200);
    expect((await request(app).get(`${A}/orders/${id}/source`)).body.promoterCode).toBe('SWEEP5A');
    // A retired answer is still not accepted as a NEW answer on another order.
    const other = await shopper();
    const o2 = await order(other, { heardFrom: 'OTHER' });
    const bad = await request(app)
      .patch(`${A}/orders/${o2.body.order.id}/source`)
      .send({ heardFrom: 'SWEEPTEMPLE' });
    expect(bad.status).toBe(422);
  });

  it('a community switched off has no delivery windows to offer by id', async () => {
    const { body } = await request(app).get(`${A}/communities`);
    const c = body.communities[body.communities.length - 1];
    const open = await request(app).get(`/api/v1/delivery-windows?communityId=${c.id}`);
    expect(open.status).toBe(200);
    await request(app).patch(`${A}/communities/${c.id}`).send({ isActive: false });
    try {
      const shut = await request(app).get(`/api/v1/delivery-windows?communityId=${c.id}`);
      expect(shut.status).toBe(404);
      // Signed out with no hint: the first community that is still served, as the list shows.
      const listed = (await request(app).get('/api/v1/communities')).body.communities;
      expect(listed.map((x) => x.id)).not.toContain(c.id);
      expect((await request(app).get('/api/v1/delivery-windows')).status).toBe(200);
    } finally {
      await request(app).patch(`${A}/communities/${c.id}`).send({ isActive: true });
    }
  });
});

describe('F. an error names the field, and never a server setting', () => {
  it('a refused setting and a refused expense edit say which field', async () => {
    const bad = await request(app)
      .put(`${A}/business/settings/appNudges`)
      .send({ countdownHours: 'six' });
    expect(bad.status).toBe(422);
    expect(Array.isArray(bad.body.error.details)).toBe(true);
    expect(bad.body.error.details[0].path).toContain('countdownHours');

    const made = await request(app).post(`${A}/finance/expenses`).send({
      date: todayISO(),
      category: 'FUEL',
      kind: 'VARIABLE',
      amountPaise: 90000,
    });
    expect(made.status).toBeLessThan(300);
    // A row whose category has since been retired: the edit itself is valid, the row is not.
    const eid = made.body.expense.id;
    await putOps('expense', eid, { ...getOps('expense', eid), category: 'SWEEP_RETIRED' });
    const edit = await request(app)
      .patch(`${A}/finance/expenses/${eid}`)
      .send({ note: 'Changed only the note' });
    expect(edit.status).toBe(422);
    expect(Array.isArray(edit.body.error.details)).toBe(true);
    expect(edit.body.error.details[0].path).toContain('category');
  });

  it('a basket note that is too long is refused in plain words', async () => {
    const s = await shopper();
    const { body: cat } = await request(app).get(`${A}/products`);
    const r = await request(app)
      .put('/api/v1/cart/items')
      .set(auth(s.token))
      .send({ productId: cat.products[0].id, quantity: 1, note: 'x'.repeat(141) });
    expect(r.status).toBe(422);
    expect(JSON.stringify(r.body.error.details)).toContain('Keep the note to 140 characters.');
  });

  it('photo search without a server key does not name the setting to the customer', async () => {
    const s = await shopper();
    const kept = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
    // 14 Dec: the photo is checked before the key now (our own lens model can answer without
    // Groq), so send a real photo, with our model switched off, to reach the "no key" answer.
    process.env.LENS_MODEL = 'off';
    const sharp = (await import('sharp')).default;
    const photo = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#3a3' },
    })
      .jpeg()
      .toBuffer();
    try {
      const r = await request(app)
        .post('/api/v1/ai/identify')
        .set(auth(s.token))
        .send({ imageBase64: photo.toString('base64'), contentType: 'image/jpeg' });
      expect(r.status).toBe(501);
      expect(JSON.stringify(r.body)).not.toMatch(/GROQ|API_KEY|server key/i);
      expect(r.body.error.message).toMatch(/not available/);
    } finally {
      if (kept !== undefined) process.env.GROQ_API_KEY = kept;
      delete process.env.LENS_MODEL;
    }
  });
});

describe('G. the buyer’s price belongs to the run on screen', () => {
  it('a price sent with no date is filed under the run the list shows, and can be decided', async () => {
    const s = await shopper();
    const o = await order(s);
    expect(o.status).toBe(201);
    // What the buyer's screen asks for: no date.
    const list = await request(app).get(`${A}/procurement`);
    const runDate = list.body.filters.date;
    expect(runDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const lines = list.body.byCategory.flatMap((g) => g.items);
    const line = lines.find((l) => l.actualCostPaise == null);
    const paid = Number(line.procureCostPaise) * 3 + 100; // well over any buffer

    const sent = await request(app)
      .post(`${A}/procurement/cost`)
      .send({ productId: line.productId, actualCostPaise: paid });
    expect(sent.status).toBe(201);
    expect(sent.body.record.status).toBe('NEEDS_APPROVAL');

    // The same screen, read again, shows the price just entered.
    const again = await request(app).get(`${A}/procurement`);
    const shown = again.body.byCategory
      .flatMap((g) => g.items)
      .find((l) => l.productId === line.productId);
    expect(Number(shown.actualCostPaise)).toBe(paid);
    expect(shown.approvalStatus).toBe('NEEDS_APPROVAL');

    const ok = await request(app)
      .post(`${A}/procurement/approve`)
      .send({ productId: line.productId, decision: 'APPROVE' });
    expect(ok.status).toBe(200);
    expect(ok.body.record.status).toBe('APPROVED');

    // The same price sent again does not undo the admin's decision.
    const repeat = await request(app)
      .post(`${A}/procurement/cost`)
      .send({ productId: line.productId, actualCostPaise: paid });
    expect(repeat.status).toBe(200);
    expect(repeat.body.unchanged).toBe(true);
    expect(repeat.body.record.status).toBe('APPROVED');
  });

  it('only the timer’s own passes use up an abandoned top-up’s checks', () => {
    // Opened the Payments page twenty times: still to be asked about.
    for (let i = 0; i < 20; i += 1) expect(mayCheckTopup('pay_sweep_1', false)).toBe(true);
    // Six scheduled passes, and then no more.
    for (let i = 0; i < 6; i += 1) expect(mayCheckTopup('pay_sweep_1', true)).toBe(true);
    expect(mayCheckTopup('pay_sweep_1', true)).toBe(false);
    expect(mayCheckTopup('pay_sweep_1', false)).toBe(false);
  });
});

describe('H. delivery staff see no more in an answer than in the list', () => {
  it('an order moved by delivery staff comes back with the contact hidden', async () => {
    const staffMobile = '9348199001';
    const granted = await request(app)
      .post(`${A}/access`)
      .send({ mobile: staffMobile, role: 'FULFILMENT', name: 'Sweep packer' });
    expect(granted.status).toBe(201);
    const staff = auth(await signIn(staffMobile));

    const s = await shopper();
    const o = await order(s);
    const id = o.body.order.id;
    // Not due today or tomorrow, so this role is shown a masked number and no flat.
    patchOrder(id, (x) => {
      x.deliveryDate = addDaysISO(todayISO(), 9);
    });
    const listed = await request(app).get(`${A}/orders/${id}`).set(staff);
    expect(listed.body.order.mobile).not.toBe(s.mobile);
    expect(listed.body.order.address?.flat).toBeUndefined();

    const moved = await request(app)
      .post(`${A}/orders/advance`)
      .set(staff)
      .send({ orderIds: [id], status: 'PACKING' });
    expect(moved.body.count).toBe(1);
    expect(moved.body.updated[0].mobile).toBe(listed.body.order.mobile);
    expect(moved.body.updated[0].address?.flat).toBeUndefined();

    const one = await setStatus(id, 'OUT_FOR_DELIVERY', staff);
    expect(one.status).toBe(200);
    expect(one.body.order.mobile).toBe(listed.body.order.mobile);
    expect(one.body.order.address?.flat).toBeUndefined();
    expect(JSON.stringify(one.body)).not.toContain(s.mobile);
  });
});

describe('I. first orders by promoter, from one read of the order book', () => {
  it('still credits each promoter with exactly their orders', async () => {
    await request(app).post(`${A}/growth/promoters`).send({
      code: 'SWEEP9A',
      name: 'Sweep nine',
      stall: 'Gate 1',
      mobile: '9876501234',
      communityId: 'com_avatar',
    });
    const a = await shopper();
    const b = await shopper();
    const oa = await order(a);
    const ob = await order(b);
    for (const o of [oa, ob]) {
      const r = await request(app)
        .patch(`${A}/orders/${o.body.order.id}/source`)
        .send({ promoterCode: 'SWEEP9A' });
      expect(r.status).toBe(200);
    }
    const today = todayISO();
    const mine = acquisition({
      from: addDaysISO(today, -1),
      to: addDaysISO(today, 1),
    }).byPromoter.find((p) => p.code === 'SWEEP9A');
    expect(mine.orders).toBe(2);
    expect(Number(mine.revenuePaise)).toBe(
      Number(getOrder(oa.body.order.id).subtotalPaise) +
        Number(getOrder(ob.body.order.id).subtotalPaise),
    );
    // A cancelled order still counts as placed, but brings no revenue.
    await setStatus(ob.body.order.id, 'CANCELLED');
    const after = acquisition({
      from: addDaysISO(today, -1),
      to: addDaysISO(today, 1),
    }).byPromoter.find((p) => p.code === 'SWEEP9A');
    expect(Number(after.revenuePaise)).toBe(Number(getOrder(oa.body.order.id).subtotalPaise));
  });
});
