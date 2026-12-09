/**
 * Rapture7 WP-8 — "Which mornings?" and the usual basket.
 *   - Chosen mornings are saved on the server with the usual basket (the last order's items).
 *   - On a chosen morning the suggestion offers the usual basket first, at today's prices.
 *   - The evening push goes to households that chose mornings, on those mornings only, even with
 *     the general push off; never twice in a day; never orders anything.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { createOrder, listProducts } = await import('../src/store.js');
const { saveSettings } = await import('../src/ops-store.js');
const { listEvents } = await import('../src/lib/events.js');
const { runTomorrowBasketPush } = await import('../src/lib/reminders.js');
const { addDaysISO, istInstantMs, todayISO, weekdayOf } = await import('../src/lib/dates.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
async function shopper() {
  const mobile = `93552${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const me = await request(app).get('/api/v1/me').set(auth(token));
  const { body: c } = await request(app).get('/api/v1/communities');
  const com = c.communities[0];
  await request(app)
    .post('/api/v1/addresses')
    .set(auth(token))
    .send({ communityId: com.id, block: com.blocks[0], flat: `${500 + seq}`, floor: '5' });
  await request(app)
    .post('/api/v1/devices')
    .set(auth(token))
    .send({ expoPushToken: `ExponentPushToken[wp8${mobile}]` });
  return { mobile, token, id: me.body.customer.id, community: com };
}
const sellable = () =>
  listProducts().filter(
    (p) => p.isActive !== false && (p.availability || 'AVAILABLE') === 'AVAILABLE',
  );
function pastOrder(ctx, date, lines) {
  return createOrder({
    customerId: ctx.id,
    customerName: 'Test',
    mobile: ctx.mobile,
    communityId: ctx.community.id,
    deliveryDate: date,
    window: 'MORNING',
    lines,
    status: 'DELIVERED',
    paymentMethod: 'COD',
    createdAt: new Date(istInstantMs(addDaysISO(date, -1), '18:00')).toISOString(),
  });
}
const prefs = (s, body) => request(app).put('/api/v1/nudges/prefs').set(auth(s.token)).send(body);

describe('WP-8 your days', () => {
  it('saves the mornings and the usual basket, and offers it first on a chosen morning', async () => {
    const s = await shopper();
    const [a, b] = sellable();
    pastOrder(s, addDaysISO(todayISO(), -3), [
      { productId: a.id, quantity: a.increment },
      { productId: b.id, quantity: b.increment },
    ]);
    const tomorrow = addDaysISO(todayISO(), 1);
    const wd = weekdayOf(tomorrow);
    const r = await prefs(s, {
      days: [wd, wd, 6 - wd === wd ? 0 : 6 - wd],
      daysSource: 'after_delivery',
    });
    expect(r.status).toBe(200);
    expect(r.body.prefs.days).toContain(wd);
    expect(new Set(r.body.prefs.days).size).toBe(r.body.prefs.days.length);
    expect(r.body.prefs.hasUsual).toBe(true);
    const ev = listEvents({ name: 'ordering_days_set' }).find((e) => e.customerId === s.id);
    expect(ev.props).toMatchObject({ source: 'after_delivery', has_usual: true });

    const sug = await request(app).get('/api/v1/nudges/tomorrow-basket').set(auth(s.token));
    expect(sug.body).toMatchObject({ chosenDay: true });
    expect(sug.body.usual.items.map((i) => i.productId).sort()).toEqual([a.id, b.id].sort());

    const cleared = await prefs(s, { days: [] });
    expect(cleared.body.prefs).toMatchObject({ days: [], hasUsual: false });
    const bad = await prefs(s, { days: [7] });
    expect(bad.status).toBe(422);
  });

  it('pushes the usual basket only on chosen mornings, once, with the general push off', async () => {
    await saveSettings('tomorrowBasket', { pushEnabled: false });
    const day = addDaysISO(todayISO(), 50); // the morning the push is for
    const s = await shopper();
    const other = await shopper(); // never chose mornings: no push while the general switch is off
    const [a] = sellable();
    pastOrder(s, addDaysISO(day, -9), [{ productId: a.id, quantity: a.increment }]);
    pastOrder(other, addDaysISO(day, -9), [{ productId: a.id, quantity: a.increment }]);
    await prefs(s, { days: [weekdayOf(day)] });

    // The evening before a morning they did NOT choose: nothing.
    const offDay = addDaysISO(day, 1);
    expect(await runTomorrowBasketPush(istInstantMs(addDaysISO(offDay, -1), '18:35'))).toBe(0);

    const at = istInstantMs(addDaysISO(day, -1), '18:35');
    expect(await runTomorrowBasketPush(at)).toBe(1);
    const feed = await request(app).get('/api/v1/notifications').set(auth(s.token));
    const note = feed.body.notifications.find((x) => x.type === 'TOMORROW_BASKET');
    expect(note.data).toMatchObject({ choice: 'usual', date: day });
    expect(note.body).toMatch(/nothing is charged/i);
    const otherFeed = await request(app).get('/api/v1/notifications').set(auth(other.token));
    expect(otherFeed.body.notifications.some((x) => x.type === 'TOMORROW_BASKET')).toBe(false);

    // The general switch turned on later that evening: the others get theirs, s not twice.
    await saveSettings('tomorrowBasket', { pushEnabled: true });
    await runTomorrowBasketPush(at + 10 * 60e3);
    const again = await request(app).get('/api/v1/notifications').set(auth(s.token));
    expect(again.body.notifications.filter((x) => x.type === 'TOMORROW_BASKET')).toHaveLength(1);
    const cart = await request(app).get('/api/v1/cart').set(auth(s.token));
    expect(cart.body.cart.items).toHaveLength(0);
    await saveSettings('tomorrowBasket', { pushEnabled: false });
  });
});
