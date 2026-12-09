/**
 * Rapture7 WP-9 — win-back: day 7 one in-app nudge, day 14 WhatsApp only with the template and
 * opt-in, nothing after day 30, once per lapse, never to muted households or ones with an order coming.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { createOrder, listProducts } = await import('../src/store.js');
const { listEvents } = await import('../src/lib/events.js');
const { runWinBack } = await import('../src/lib/reminders.js');
const { addDaysISO, istInstantMs, todayISO } = await import('../src/lib/dates.js');

const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
async function household() {
  const mobile = `93774${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const me = await request(app).get('/api/v1/me').set(auth(token));
  await request(app)
    .post('/api/v1/devices')
    .set(auth(token))
    .send({ expoPushToken: `ExponentPushToken[wb${mobile}]` });
  return { token, id: me.body.customer.id, mobile };
}
const p = () => listProducts().find((x) => x.isActive !== false);
function delivered(h, date, status = 'DELIVERED') {
  const prod = p();
  return createOrder({
    customerId: h.id,
    customerName: 'Test',
    mobile: h.mobile,
    communityId: 'c1',
    deliveryDate: date,
    window: 'MORNING',
    lines: [{ productId: prod.id, quantity: prod.increment }],
    status,
    paymentMethod: 'COD',
    createdAt: new Date(istInstantMs(addDaysISO(date, -1), '18:00')).toISOString(),
  });
}
const winBacks = async (h) =>
  (await request(app).get('/api/v1/notifications').set(auth(h.token))).body.notifications.filter(
    (n) => n.type === 'WIN_BACK',
  );

describe('WP-9 win-back', () => {
  it('nudges once on day 7, skips the muted, the ordered and day 31+', async () => {
    const run = addDaysISO(todayISO(), 90);
    const lapsed = await household();
    delivered(lapsed, addDaysISO(run, -7));
    const muted = await household();
    delivered(muted, addDaysISO(run, -7));
    await request(app)
      .put('/api/v1/nudges/prefs')
      .set(auth(muted.token))
      .send({ remindersMuted: true });
    const coming = await household();
    delivered(coming, addDaysISO(run, -7));
    delivered(coming, addDaysISO(run, 1), 'CONFIRMED');
    const gone = await household();
    delivered(gone, addDaysISO(run, -31));

    expect(await runWinBack(istInstantMs(run, '11:01'))).toBeGreaterThanOrEqual(1);
    const mine = await winBacks(lapsed);
    expect(mine).toHaveLength(1);
    expect(mine[0].body).not.toMatch(/₹|%|off/i);
    for (const h of [muted, coming, gone]) expect(await winBacks(h)).toHaveLength(0);
    const ev = listEvents({ name: 'win_back_sent', toMs: Infinity }).find(
      (e) => e.customerId === lapsed.id,
    );
    expect(ev.props).toMatchObject({ day: 7, channel: 'push' });

    // Next day: not again for the same lapse.
    await runWinBack(istInstantMs(addDaysISO(run, 1), '11:01'));
    expect(await winBacks(lapsed)).toHaveLength(1);
    // Day 14 without a WhatsApp template configured: nothing is sent or recorded.
    await runWinBack(istInstantMs(addDaysISO(run, 7), '11:01'));
    expect(
      listEvents({ name: 'win_back_sent', toMs: Infinity }).filter(
        (e) => e.customerId === lapsed.id,
      ),
    ).toHaveLength(1);
  });

  it('can be switched off', async () => {
    await request(app).put('/api/v1/admin/business/settings/winBack').send({ enabled: false });
    const run = addDaysISO(todayISO(), 120);
    const h = await household();
    delivered(h, addDaysISO(run, -7));
    expect(await runWinBack(istInstantMs(run, '11:01'))).toBe(0);
    await request(app).put('/api/v1/admin/business/settings/winBack').send({ enabled: true });
  });
});
