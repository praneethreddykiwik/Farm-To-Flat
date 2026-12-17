/**
 * Standing orders: a household's recurring weekly basket. Saved once (items + weekdays), priced
 * fresh on read, paused/resumed/removed — and never placed automatically. One OpsRecord per
 * customer; the app fills the cart from it and the buyer still confirms.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { todayISO, addDaysISO, weekdayOf } = await import('../src/lib/dates.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
let token;
let items;

const get = (t = token) => request(app).get('/api/v1/standing-orders').set(auth(t));
const put = (body, t = token) => request(app).put('/api/v1/standing-orders').set(auth(t)).send(body);
const del = (t = token) => request(app).delete('/api/v1/standing-orders').set(auth(t));
const pause = (body = {}, t = token) =>
  request(app).post('/api/v1/standing-orders/pause').set(auth(t)).send(body);
const resume = (t = token) =>
  request(app).post('/api/v1/standing-orders/resume').set(auth(t)).send({});

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

beforeAll(async () => {
  const mobile = '9224155055';
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  token = v.body.accessToken;
  const { body } = await request(app).get('/api/v1/catalog');
  items = body.products
    .filter((p) => (p.availability || 'AVAILABLE') === 'AVAILABLE')
    .slice(0, 3)
    .map((p) => ({ productId: p.id, quantity: String(p.increment) }));
});

describe('standing orders', () => {
  it('needs a signed-in customer', async () => {
    expect((await request(app).get('/api/v1/standing-orders')).status).toBe(401);
    expect(
      (await request(app).put('/api/v1/standing-orders').send({ items, days: ALL_DAYS })).status,
    ).toBe(401);
  });

  it('runs the whole lifecycle: save → price → pause → resume → skip → remove', async () => {
    await del(); // start clean regardless of other tests
    expect((await get()).body.standingOrder).toBe(null);

    // Save a basket on every weekday.
    let r = await put({ items, days: ALL_DAYS });
    expect(r.status).toBe(200);
    expect(r.body.standingOrder.items).toEqual(items);
    expect(r.body.standingOrder.days).toEqual(ALL_DAYS);
    expect(r.body.standingOrder.active).toBe(true);
    expect(r.body.preview.items.length).toBe(items.length);
    expect(Number(r.body.preview.totalPaise)).toBeGreaterThan(0);
    expect(r.body.appliesTomorrow).toBe(true);
    expect(r.body.nextDate).toBeTruthy();

    // Survives a reload.
    expect((await get()).body.standingOrder.items).toEqual(items);

    // Pause (off): no longer due.
    r = await pause();
    expect(r.status).toBe(200);
    expect(r.body.standingOrder.active).toBe(false);
    expect(r.body.appliesTomorrow).toBe(false);

    // Resume: due again.
    r = await resume();
    expect(r.body.standingOrder.active).toBe(true);
    expect(r.body.appliesTomorrow).toBe(true);

    // Skip up to a date: stays on, but not due tomorrow.
    const tomorrow = addDaysISO(todayISO(), 1);
    r = await pause({ until: tomorrow });
    expect(r.body.standingOrder.active).toBe(true);
    expect(r.body.standingOrder.pausedUntil).toBe(tomorrow);
    expect(r.body.appliesTomorrow).toBe(false);

    // Remove.
    expect((await del()).status).toBe(200);
    expect((await get()).body.standingOrder).toBe(null);

    // Nothing left to pause.
    expect((await pause()).status).toBe(404);
  });

  it('only fires on the chosen weekday', async () => {
    const otherDay = (weekdayOf(addDaysISO(todayISO(), 1)) + 1) % 7;
    const r = await put({ items, days: [otherDay] });
    expect(r.status).toBe(200);
    expect(r.body.standingOrder.days).toEqual([otherDay]);
    expect(r.body.appliesTomorrow).toBe(false);
    await del();
  });

  it('refuses a basket of only unknown products', async () => {
    const r = await put({ items: [{ productId: 'p_gone', quantity: '1' }], days: ALL_DAYS });
    expect(r.status).toBe(422);
  });

  it('refuses nonsense', async () => {
    for (const body of [
      {},
      { items, days: [] },
      { items, days: [7] },
      { items: [], days: ALL_DAYS },
      { items: [{ productId: 'x', quantity: '0' }], days: ALL_DAYS },
      { items, days: [0, 1, 2, 3, 4, 5, 6, 0] },
    ])
      expect((await put(body)).status).toBe(422);
  });
});
