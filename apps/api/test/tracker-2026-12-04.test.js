/**
 * The owner's issue tracker, entries dated 4 Dec 2026 — the server half of each fix:
 *   #5  Save on an order's source with nothing altered changes nothing and audits nothing;
 *   #6  a top-up the gateway's webhook already captured still answers with the wallet balance,
 *       so the app never says "your balance is now ₹0";
 *   #8  a coupon made without a label still reads as "₹50 off" in the basket, never "undefined";
 *   #9  the Friday report spreadsheet says which week it covers and when it was downloaded;
 *   #13 the expenses on screen can be downloaded as a spreadsheet — admins only, and audited.
 *   #23 a delivery slot that was removed while orders against it are still open is named as that.
 */
import { describe, expect, it, beforeAll } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { updatePaymentSettings, patchOrder } = await import('../src/store.js');
const { roleMayAccess } = await import('../src/routes/admin/auth.js');
const { ROLES } = await import('../src/lib/roles.js');
const { _memoryTrail } = await import('../src/lib/audit.js');
const { todayISO } = await import('../src/lib/dates.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
async function shopper() {
  const mobile = `93470${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const me = await request(app).get('/api/v1/me').set(auth(v.body.accessToken));
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(v.body.accessToken))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${700 + seq}`, floor: '7' });
  return { token: v.body.accessToken, id: me.body.customer.id, addressId: a.body.address.id };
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

beforeAll(() =>
  updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000, deliveryOtpEnabled: true }),
);

describe('#5 order source: Save with nothing altered', () => {
  it('answers unchanged and writes no correction to the audit trail', async () => {
    await request(app)
      .post(`${A}/growth/promoters`)
      .send({
        code: 'TRK5A',
        name: 'Tracker five',
        stall: 'Gate 1',
        mobile: '9876501234',
        communityId: 'com_avatar',
      });
    const s = await shopper();
    const o = await order(s, { heardFrom: 'OTHER' });
    expect(o.status).toBe(201);
    const id = o.body.order.id;
    const before = audited('ORDER_SOURCE_CORRECTED');

    // Exactly what the form sends when it is opened and saved untouched.
    const same = await request(app)
      .patch(`${A}/orders/${id}/source`)
      .send({ promoterCode: null, heardFrom: 'OTHER' });
    expect(same.status).toBe(200);
    expect(same.body.unchanged).toBe(true);
    expect(audited('ORDER_SOURCE_CORRECTED')).toBe(before);

    // A real correction still goes through, and is still recorded.
    const fix = await request(app)
      .patch(`${A}/orders/${id}/source`)
      .send({ promoterCode: 'TRK5A' });
    expect(fix.status).toBe(200);
    expect(fix.body.unchanged).toBeUndefined();
    expect(audited('ORDER_SOURCE_CORRECTED')).toBe(before + 1);
    const src = await request(app).get(`${A}/orders/${id}/source`);
    expect(src.body.promoterCode).toBe('TRK5A');

    // …and saving that same answer again is, again, not a correction.
    const again = await request(app)
      .patch(`${A}/orders/${id}/source`)
      .send({ promoterCode: 'TRK5A', heardFrom: 'OTHER' });
    expect(again.body.unchanged).toBe(true);
    expect(audited('ORDER_SOURCE_CORRECTED')).toBe(before + 1);
  });

  it('still refuses a code that is not a promoter', async () => {
    const s = await shopper();
    const o = await order(s);
    const bad = await request(app)
      .patch(`${A}/orders/${o.body.order.id}/source`)
      .send({ promoterCode: 'NOPE99' });
    expect(bad.status).toBe(422);
  });
});

describe('#6 wallet top-up answered a second time', () => {
  it('says the balance again, and credits the wallet only once', async () => {
    const s = await shopper();
    const top = await request(app)
      .post('/api/v1/wallet/topup')
      .set(auth(s.token))
      .send({ amountPaise: 50000 });
    const paymentId = top.body.paymentIntent.paymentId;
    const first = await request(app)
      .post('/api/v1/payments/verify')
      .set(auth(s.token))
      .send({ paymentId, success: true });
    expect(first.body.status).toBe('CAPTURED');
    expect(first.body.walletBalancePaise).toBe('50000');

    const second = await request(app)
      .post('/api/v1/payments/verify')
      .set(auth(s.token))
      .send({ paymentId, success: true });
    expect(second.body.duplicate).toBe(true);
    expect(second.body.walletBalancePaise).toBe('50000'); // told, and not credited twice
    const wallet = await request(app).get('/api/v1/wallet').set(auth(s.token));
    expect(String(wallet.body.wallet?.balancePaise ?? wallet.body.balancePaise)).toBe('50000');
  });

  it('never tells one customer about another customer’s payment', async () => {
    const mine = await shopper();
    const other = await shopper();
    const top = await request(app)
      .post('/api/v1/wallet/topup')
      .set(auth(mine.token))
      .send({ amountPaise: 50000 });
    expect(top.body.paymentIntent, JSON.stringify(top.body)).toBeTruthy();
    const paymentId = top.body.paymentIntent.paymentId;
    await request(app)
      .post('/api/v1/payments/verify')
      .set(auth(mine.token))
      .send({ paymentId, success: true });
    const peek = await request(app)
      .post('/api/v1/payments/verify')
      .set(auth(other.token))
      .send({ paymentId, success: true });
    expect(peek.status).toBeGreaterThanOrEqual(400);
    expect(peek.body.walletBalancePaise).toBeUndefined();
  });
});

describe('#8 a coupon made without a label', () => {
  it('reads as what it takes off, in the basket', async () => {
    const made = await request(app)
      .post(`${A}/coupons`)
      .send({ code: 'TRKNOLABEL', type: 'FLAT', valuePaise: 5000 });
    expect(made.status).toBeLessThan(300);
    const s = await shopper();
    await fillCart(s);
    const applied = await request(app)
      .post('/api/v1/cart/coupon')
      .set(auth(s.token))
      .send({ code: 'TRKNOLABEL' });
    expect(applied.status).toBe(200);
    expect(applied.body.cart.coupon.label).toBe('₹50 off');
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    expect(cart.body.cart.coupon.label).toBe('₹50 off');
  });
});

describe('#9 the Friday report spreadsheet', () => {
  it('says which week it covers and when it was downloaded', async () => {
    const x = await asBuffer(request(app).get(`${A}/report/weekly.xlsx?week=2026-11-04`));
    expect(x.status).toBe(200);
    const rows = await sheetText(x.body);
    const week = rows.find((r) => r.startsWith('Week |'));
    expect(week).toMatch(/Mon 2 Nov 2026 to Sun 8 Nov 2026/);
    expect(rows.some((r) => r.startsWith('Report downloaded on |'))).toBe(true);
  });
});

describe('#13 expenses as a spreadsheet', () => {
  it('downloads the same rows the page lists, and records that it was downloaded', async () => {
    const today = todayISO();
    const made = await request(app).post(`${A}/finance/expenses`).send({
      date: today,
      category: 'FUEL',
      kind: 'VARIABLE',
      amountPaise: 185050,
      vendor: 'Tracker Petrol',
      note: 'Van diesel for the tracker test',
    });
    expect(made.status).toBeLessThan(300);
    const before = audited('EXPENSES_EXPORTED');
    const x = await asBuffer(
      request(app).get(`${A}/finance/expenses/export.xlsx?from=${today}&to=${today}`),
    );
    expect(x.status).toBe(200);
    expect(x.headers['content-type']).toContain('spreadsheetml');
    const rows = await sheetText(x.body);
    const row = rows.find((r) => r.includes('Tracker Petrol'));
    expect(row).toBeTruthy();
    expect(row).toContain('1850.5');
    expect(row).toContain('Van diesel for the tracker test');
    expect(audited('EXPENSES_EXPORTED')).toBe(before + 1);

    // The page and the file agree on what is in the range.
    const list = await request(app).get(`${A}/finance/expenses?from=${today}&to=${today}`);
    const dataRows = rows.filter((r) => /^\d{4}-\d{2}-\d{2} \|/.test(r));
    expect(dataRows).toHaveLength(list.body.expenses.length);
  });

  it('is for admins and the owner only', () => {
    const path = '/finance/expenses/export.xlsx';
    expect(roleMayAccess('SUPER_ADMIN', path, 'GET')).toBe(true);
    expect(roleMayAccess('ADMIN', path, 'GET')).toBe(true);
    for (const role of ROLES.filter((r) => r !== 'SUPER_ADMIN' && r !== 'ADMIN'))
      expect(roleMayAccess(role, path, 'GET')).toBe(false);
  });
});

describe('#23 a slot no community offers any more', () => {
  it('is listed in words, and as no longer offered — not by its raw key', async () => {
    const s = await shopper();
    const o = await order(s);
    expect(o.status).toBe(201);
    // The slot this open order was placed in has since been removed from every community.
    patchOrder(o.body.order.id, (x) => {
      x.window = 'LATE_NIGHT';
    });
    expect(o.body.order.status).toBe('CONFIRMED');
    const p = await request(app).get(`${A}/procurement?date=all`);
    expect(p.status).toBe(200);
    const slot = p.body.windows.find((w) => w.key === 'LATE_NIGHT');
    expect(slot?.label).toBe('Late night (no longer offered)');
    // Slots that are offered keep their own names.
    expect(p.body.windows.filter((w) => /no longer offered/.test(w.label))).toHaveLength(1);
  });
});

/**
 * Found by looking for the same KIND of mistake elsewhere, not by a tracker row: the staff alert
 * for a customer's complaint printed the stored code ("F2F-4220 · Asha · WRONG_ITEM"), the same
 * slip as the raw "EVENING" slot in #23.
 */
describe('a complaint alert names the reason in words', () => {
  it('says "Wrong item", never the stored code', async () => {
    const s = await shopper();
    const o = await order(s);
    expect(o.status).toBe(201);
    patchOrder(o.body.order.id, (x) => {
      x.status = 'DELIVERED';
      x.deliveredAt = new Date().toISOString();
    });
    const r = await request(app)
      .post(`/api/v1/orders/${o.body.order.id}/issue`)
      .set(auth(s.token))
      .send({ reason: 'WRONG_ITEM', note: 'Got beans, ordered peas.' });
    expect(r.status).toBe(201);
    const a = await request(app).get(`${A}/alerts?status=open`);
    const mine = a.body.alerts.find((x) => x.data?.issueId === r.body.issue.id);
    expect(mine?.body).toContain('Wrong item');
    expect(mine?.body).not.toContain('WRONG_ITEM');
  });
});
