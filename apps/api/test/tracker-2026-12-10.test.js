/**
 * Issue tracker, 10 Dec 2026 (the last ten rows), through the HTTP API:
 *   #2  a neighbour's invite pays the inviter when the invited household's first CASH order is
 *       delivered at the door — and a first order below the referral minimum pays nothing, with the
 *       reason on the record (the two orders the tester checked were ₹224 and ₹207);
 *   #3  the weekly spreadsheet explains its columns ("household" first) on a Guide sheet;
 *   #4  its dates are real Excel dates in India time, formatted with the day, not text in UTC.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { getOrder, listProducts, updatePaymentSettings } = await import('../src/store.js');
const { getOps } = await import('../src/ops-store.js');
const { asIstCell } = await import('../src/lib/xlsx.js');
const { todayISO } = await import('../src/lib/dates.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;

async function shopper() {
  const mobile = `93471${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const me = await request(app).get('/api/v1/me').set(auth(token));
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  const a = await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${500 + seq}`, floor: '3' });
  return { mobile, token, id: me.body.customer.id, addressId: a.body.address.id };
}

const sellable = () =>
  listProducts().filter(
    (p) => p.isActive !== false && (p.availability || 'AVAILABLE') === 'AVAILABLE',
  );

async function placeCodOrder(ctx, code) {
  for (const p of sellable()) {
    const put = await request(app)
      .put('/api/v1/cart/items')
      .set(auth(ctx.token))
      .send({ productId: p.id, quantity: 3 });
    if (put.status >= 400) continue;
    const cart = await request(app).get('/api/v1/cart').set(auth(ctx.token));
    if (cart.body.cart?.meetsMinimum && cart.body.cart.items.length >= 3) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${ctx.addressId}`)
    .set(auth(ctx.token));
  const win = w.body.windows.find((x) => x.isOpen);
  return request(app)
    .post('/api/v1/orders')
    .set(auth(ctx.token))
    .send({
      addressId: ctx.addressId,
      deliveryDate: win.date,
      window: win.window,
      paymentMethod: 'COD',
      heardFrom: 'NEIGHBOUR',
      ...(code ? { code } : {}),
    });
}

/** The door: packed, out, then the delivery code and the cash, as the delivery app does it. */
async function deliverAtDoor(orderId) {
  await request(app).patch(`${A}/orders/${orderId}/status`).send({ status: 'PACKING' });
  await request(app).patch(`${A}/orders/${orderId}/status`).send({ status: 'OUT_FOR_DELIVERY' });
  const o = getOrder(orderId);
  const r = await request(app)
    .post(`${A}/orders/${orderId}/deliver`)
    .send({ otp: o.deliveryOtp, collectedPaise: Number(o.totalPaise) });
  expect(r.status).toBe(200);
}

const referralCredits = async (ctx) => {
  const w = await request(app).get('/api/v1/wallet').set(auth(ctx.token));
  return w.body.ledger.filter((e) => e.source === 'REFERRAL' || /invited/i.test(e.note || ''));
};

beforeAll(() => {
  updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000, deliveryOtpEnabled: true });
});

describe('#2 the invite reward on a cash first order', () => {
  it('pays the inviter once the invited first order is delivered at the door', async () => {
    await request(app)
      .put(`${A}/growth/settings`)
      .send({ referralEnabled: true, referralMinOrderPaise: 0 });
    const inviter = await shopper();
    const inv = await request(app).get('/api/v1/growth/invite').set(auth(inviter.token));
    const code = inv.body.code;
    expect(code).toMatch(/^NB/);

    const neighbour = await shopper();
    // Checked first, as the sign-up box and the checkout box both do.
    const chk = await request(app)
      .post('/api/v1/growth/check-code')
      .set(auth(neighbour.token))
      .send({ code });
    expect(chk.status).toBe(200);
    expect(chk.body.kind).toBe('INVITE');

    const o = await placeCodOrder(neighbour, code);
    expect(o.status).toBeLessThan(300);
    expect(getOps('referral', neighbour.id)).toMatchObject({ status: 'PENDING' });
    expect(await referralCredits(inviter)).toHaveLength(0); // not on placing

    await deliverAtDoor(o.body.order.id);
    expect(getOps('referral', neighbour.id)).toMatchObject({ status: 'REWARDED' });
    const paid = await referralCredits(inviter);
    expect(paid).toHaveLength(1);
    expect(Number(paid[0].amountPaise)).toBeGreaterThan(0);
  });

  it('a first order under the minimum pays nothing, and says why', async () => {
    // ₹10,000, the highest the setting takes: far above any test basket.
    const set = await request(app)
      .put(`${A}/growth/settings`)
      .send({ referralMinOrderPaise: 1_000_000 });
    expect(set.status).toBeLessThan(300);
    const inviter = await shopper();
    const { body } = await request(app).get('/api/v1/growth/invite').set(auth(inviter.token));
    const neighbour = await shopper();
    const o = await placeCodOrder(neighbour, body.code);
    expect(o.status).toBeLessThan(300);
    await deliverAtDoor(o.body.order.id);
    expect(getOps('referral', neighbour.id)).toMatchObject({
      status: 'VOID',
      reason: 'BELOW_MINIMUM',
    });
    expect(await referralCredits(inviter)).toHaveLength(0);
    await request(app).put(`${A}/growth/settings`).send({ referralMinOrderPaise: 0 });
  });
});

describe('#3 and #4 the weekly spreadsheet', () => {
  const asBuffer = (req) =>
    req.buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  it('turns times into India-time dates and days into dates, leaving anything else alone', () => {
    // 10:23 UTC is 3:53 pm in India.
    const d = asIstCell('2026-12-10T10:23:56.140Z');
    expect(d).toBeInstanceOf(Date);
    expect(d.toISOString()).toBe('2026-12-10T15:53:56.140Z');
    expect(asIstCell('2026-12-11').toISOString()).toBe('2026-12-11T00:00:00.000Z');
    expect(asIstCell(null)).toBeNull();
    expect(asIstCell('')).toBeNull();
    expect(asIstCell('not a date')).toBe('not a date');
  });

  it('has real dates with the day spelled out, and a Guide sheet that explains household', async () => {
    const shop = await shopper();
    const o = await placeCodOrder(shop);
    expect(o.status).toBeLessThan(300);
    const x = await asBuffer(request(app).get(`${A}/report/weekly.xlsx?week=${todayISO()}`));
    expect(x.status).toBe(200);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);

    const orders = wb.getWorksheet('Orders');
    const head = orders.getRow(1).values;
    const col = (name) => orders.getColumn(head.indexOf(name));
    const mine = [];
    orders.eachRow((row, n) => {
      if (n > 1 && row.getCell(head.indexOf('order_number')).value === o.body.order.orderNumber)
        mine.push(row);
    });
    expect(mine).toHaveLength(1);
    const placed = mine[0].getCell(head.indexOf('placed_at')).value;
    expect(placed).toBeInstanceOf(Date);
    // The India wall-clock time of the order, not UTC.
    const created = Date.parse(getOrder(o.body.order.id).createdAt);
    expect(placed.getTime()).toBe(created + 5.5 * 3600 * 1000);
    expect(mine[0].getCell(head.indexOf('delivery_date')).value).toBeInstanceOf(Date);
    // Every date format writes the day out, so a cell can never read as month and year only.
    for (const name of ['placed_at', 'delivery_date', 'delivered_at'])
      expect(col(name).numFmt).toMatch(/dd mmm yyyy/);
    // Header names are unchanged: the agency's sheets read them.
    expect(head).toEqual(expect.arrayContaining(['household', 'placed_at', 'delivery_date']));

    const guide = wb.getWorksheet('Guide');
    expect(guide).toBeTruthy();
    const lines = [];
    guide.eachRow((row) => lines.push(row.values.filter(Boolean).join(' | ')));
    const household = lines.find((l) => l.startsWith('household |'));
    expect(household).toMatch(/same customer has the same code every week/);
    expect(household).toMatch(/without the file holding a name, phone number or flat/);
  });
});
