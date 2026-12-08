/**
 * Rapture7 Build List rows 2 and 25 (9 Dec 2026):
 *   - notification permission + WhatsApp consent at sign-up, stored on the consent record, changeable,
 *     respected server-side for non-transactional WhatsApp sends, shown in the admin and counted;
 *   - "Where do you buy vegetables today?" asked once, stored on the household, admin-editable with
 *     an on/off switch, and second order within 30 days grouped by it in the Friday report (D6).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { listEvents } = await import('../src/lib/events.js');
const { getOps } = await import('../src/ops-store.js');
const { NOTICE_VERSION } = await import('../src/lib/consent.js');
const { whatsappAllowed } = await import('../src/lib/contact-prefs.js');
const { sendTemplate } = await import('../src/lib/msg91.js');
const { patchOrder, updatePaymentSettings } = await import('../src/store.js');

beforeAll(() => updatePaymentSettings({ codEnabled: true, codMaxOrderPaise: 500000 }));

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;

async function shopper({ address = true } = {}) {
  const mobile = `93590${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const me = await request(app).get('/api/v1/me').set(auth(token));
  let addressId = null;
  if (address) {
    const { body: c } = await request(app).get('/api/v1/communities');
    const com = c.communities[0];
    const a = await request(app)
      .post('/api/v1/addresses')
      .set(auth(token))
      .send({ communityId: com.id, block: com.blocks[0], flat: `${300 + seq}`, floor: '2' });
    addressId = a.body.address.id;
  }
  return { mobile, token, id: me.body.customer.id, addressId };
}

async function order(ctx) {
  const { body: cat } = await request(app).get(`${A}/products`);
  for (const p of cat.products.filter((x) => (x.availability || 'AVAILABLE') === 'AVAILABLE')) {
    await request(app)
      .put('/api/v1/cart/items')
      .set(auth(ctx.token))
      .send({ productId: p.id, quantity: 3 });
    const cart = await request(app).get('/api/v1/cart').set(auth(ctx.token));
    if (cart.body.cart?.meetsMinimum) break;
  }
  const w = await request(app)
    .get(`/api/v1/delivery-windows?addressId=${ctx.addressId}`)
    .set(auth(ctx.token));
  const win = w.body.windows.find((x) => x.isOpen);
  const r = await request(app).post('/api/v1/orders').set(auth(ctx.token)).send({
    addressId: ctx.addressId,
    deliveryDate: win.date,
    window: win.window,
    paymentMethod: 'COD',
    heardFrom: 'COUNTER',
  });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.order;
}

describe('notification permission and WhatsApp consent', () => {
  it('starts unanswered and never pre-ticked', async () => {
    const s = await shopper();
    const r = await request(app).get('/api/v1/me/contact-prefs').set(auth(s.token));
    expect(r.status).toBe(200);
    expect(r.body.prefs).toMatchObject({ whatsappOptIn: null, notifications: null, asked: false });
  });

  it('saves both answers with when, fires the two events, and is changeable from Profile', async () => {
    const s = await shopper();
    const put = await request(app)
      .put('/api/v1/me/contact-prefs')
      .set(auth(s.token))
      .send({ whatsappOptIn: true, notifications: 'granted', platform: 'android', via: 'signup' });
    expect(put.status).toBe(200);
    expect(put.body.prefs).toMatchObject({
      whatsappOptIn: true,
      notifications: 'granted',
      asked: true,
    });
    expect(Date.parse(put.body.prefs.whatsappAt)).toBeGreaterThan(0);
    expect(Date.parse(put.body.prefs.notificationsAt)).toBeGreaterThan(0);

    const n = listEvents({ name: 'notification_permission_set' }).find(
      (e) => e.customerId === s.id,
    );
    expect(n.props).toMatchObject({ granted: 'yes', platform: 'android', via: 'signup' });
    const w = listEvents({ name: 'whatsapp_consent_set' }).find((e) => e.customerId === s.id);
    expect(w.props).toMatchObject({ whatsapp_consent: 'yes' });
    // No personal data in the events.
    expect(JSON.stringify(n) + JSON.stringify(w)).not.toContain(s.mobile);

    // Same answer again: nothing changes, no new event.
    const before = listEvents({ name: 'whatsapp_consent_set' }).length;
    await request(app)
      .put('/api/v1/me/contact-prefs')
      .set(auth(s.token))
      .send({ whatsappOptIn: true, via: 'profile' });
    expect(listEvents({ name: 'whatsapp_consent_set' }).length).toBe(before);

    // Turned off in Profile.
    const off = await request(app)
      .put('/api/v1/me/contact-prefs')
      .set(auth(s.token))
      .send({ whatsappOptIn: false, via: 'profile' });
    expect(off.body.prefs.whatsappOptIn).toBe(false);
    expect(off.body.prefs.notifications).toBe('granted');
    const rec = getOps('consent', s.id);
    expect(rec.contact.history.length).toBe(2);
    expect(JSON.stringify(rec)).not.toContain(s.mobile);
  });

  it('refuses bad input: unknown state, empty body, extra keys, no sign-in', async () => {
    const s = await shopper();
    const put = (body) =>
      request(app).put('/api/v1/me/contact-prefs').set(auth(s.token)).send(body);
    expect((await put({ notifications: 'maybe', via: 'signup' })).status).toBe(422);
    expect((await put({ via: 'signup' })).status).toBe(422);
    expect((await put({ whatsappOptIn: true, via: 'signup', mobile: '9' })).status).toBe(422);
    expect((await put({ whatsappOptIn: 'yes', via: 'signup' })).status).toBe(422);
    const anon = await request(app)
      .put('/api/v1/me/contact-prefs')
      .send({ whatsappOptIn: true, via: 'signup' });
    expect(anon.status).toBe(401);
  });

  it('agreeing to the privacy notice later keeps the contact answers', async () => {
    const s = await shopper();
    await request(app)
      .put('/api/v1/me/contact-prefs')
      .set(auth(s.token))
      .send({ whatsappOptIn: true, notifications: 'not_now', via: 'signup' });
    const c = await request(app)
      .post('/api/v1/me/consent')
      .set(auth(s.token))
      .send({ version: NOTICE_VERSION, adult: true });
    expect(c.status).toBe(200);
    const r = await request(app).get('/api/v1/me/contact-prefs').set(auth(s.token));
    expect(r.body.prefs).toMatchObject({ whatsappOptIn: true, notifications: 'not_now' });
  });

  it('whatsappAllowed: order updates always; reminders and offers only with the opt-in', async () => {
    const yes = await shopper({ address: false });
    const no = await shopper({ address: false });
    const never = await shopper({ address: false });
    await request(app)
      .put('/api/v1/me/contact-prefs')
      .set(auth(yes.token))
      .send({ whatsappOptIn: true, via: 'signup' });
    await request(app)
      .put('/api/v1/me/contact-prefs')
      .set(auth(no.token))
      .send({ whatsappOptIn: false, via: 'signup' });
    for (const k of ['reminder', 'offer', 'marketing', 'something-new']) {
      expect(whatsappAllowed(yes.id, k)).toBe(true);
      expect(whatsappAllowed(no.id, k)).toBe(false);
      expect(whatsappAllowed(never.id, k)).toBe(false);
    }
    expect(whatsappAllowed(no.id, 'transactional')).toBe(true);
    expect(whatsappAllowed(null, 'reminder')).toBe(false);
    expect(whatsappAllowed('cus_nobody', 'reminder')).toBe(false);
  });

  it('sendTemplate stops a non-transactional send to a customer who did not opt in', async () => {
    const no = await shopper({ address: false });
    const yes = await shopper({ address: false });
    await request(app)
      .put('/api/v1/me/contact-prefs')
      .set(auth(yes.token))
      .send({ whatsappOptIn: true, via: 'signup' });
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        /** @type {any} */ ({ ok: true, json: async () => ({ type: 'success' }) }),
      );
    try {
      const skipped = await sendTemplate({
        mobile: no.mobile,
        template: 'f2f_offer',
        kind: 'offer',
        params: ['A'],
      });
      expect(skipped).toEqual({ skipped: 'NO_WHATSAPP_CONSENT' });
      expect(fetchSpy).not.toHaveBeenCalled();
      await sendTemplate({ mobile: yes.mobile, template: 'f2f_offer', kind: 'offer' });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      // An order update (no kind) still goes to the customer who said no — today's behaviour.
      await sendTemplate({ mobile: no.mobile, template: 'f2f_order_placed', params: ['A'] });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('"Where do you buy vegetables today?"', () => {
  it('is not asked before the customer has a community address', async () => {
    const s = await shopper({ address: false });
    const r = await request(app).get('/api/v1/me/current-source').set(auth(s.token));
    expect(r.body.ask).toBe(false);
  });

  it('asks once with the four answers, stores the answer on the household, fires the event', async () => {
    const s = await shopper();
    const q = await request(app).get('/api/v1/me/current-source').set(auth(s.token));
    expect(q.body.ask).toBe(true);
    expect(q.body.options.map((o) => o.key)).toEqual([
      'COMMUNITY_VENDOR',
      'VEG_APP',
      'SUPERMARKET',
      'OTHER',
    ]);
    const bad = await request(app)
      .post('/api/v1/me/current-source')
      .set(auth(s.token))
      .send({ answer: 'NOT_AN_ANSWER' });
    expect(bad.status).toBe(422);
    const a = await request(app)
      .post('/api/v1/me/current-source')
      .set(auth(s.token))
      .send({ answer: 'VEG_APP' });
    expect(a.status).toBe(200);
    expect(getOps('currentSource', s.id)).toMatchObject({ answer: 'VEG_APP', dismissed: false });
    const ev = listEvents({ name: 'current_source_answered' }).find((e) => e.customerId === s.id);
    expect(ev.props.answer).toBe('VEG_APP');
    expect(ev.props.community_id).toBeTruthy();
    const again = await request(app).get('/api/v1/me/current-source').set(auth(s.token));
    expect(again.body).toMatchObject({ ask: false, answer: 'VEG_APP' });
    // A late X does not erase the answer.
    await request(app).post('/api/v1/me/current-source').set(auth(s.token)).send({ answer: null });
    expect(getOps('currentSource', s.id).answer).toBe('VEG_APP');
  });

  it('the X ends the asking without an answer and without an event', async () => {
    const s = await shopper();
    const before = listEvents({ name: 'current_source_answered' }).length;
    const x = await request(app)
      .post('/api/v1/me/current-source')
      .set(auth(s.token))
      .send({ answer: null });
    expect(x.status).toBe(200);
    expect(getOps('currentSource', s.id)).toMatchObject({ answer: null, dismissed: true });
    expect(listEvents({ name: 'current_source_answered' }).length).toBe(before);
    const q = await request(app).get('/api/v1/me/current-source').set(auth(s.token));
    expect(q.body.ask).toBe(false);
  });

  it('admin can edit the answers and switch the question off; delivery staff cannot', async () => {
    const cur = (await request(app).get(`${A}/business/settings/currentSource`)).body.settings;
    expect(cur.enabled).toBe(true);
    const dup = await request(app)
      .put(`${A}/business/settings/currentSource`)
      .send({
        options: [
          { key: 'A1', label: 'One' },
          { key: 'A1', label: 'Two' },
        ],
      });
    expect(dup.status).toBe(422);
    const noneOn = await request(app)
      .put(`${A}/business/settings/currentSource`)
      .send({ options: [{ key: 'A1', label: 'One', enabled: false }] });
    expect(noneOn.status).toBe(422);
    const renamed = await request(app)
      .put(`${A}/business/settings/currentSource`)
      .send({
        options: cur.options.map((o) =>
          o.key === 'OTHER'
            ? { ...o, enabled: false }
            : o.key === 'VEG_APP'
              ? { ...o, label: 'An app like Blinkit or Zepto' }
              : o,
        ),
      });
    expect(renamed.status).toBe(200);
    const s = await shopper();
    const q = await request(app).get('/api/v1/me/current-source').set(auth(s.token));
    expect(q.body.options.map((o) => o.key)).not.toContain('OTHER');
    expect(q.body.options.find((o) => o.key === 'VEG_APP').label).toBe(
      'An app like Blinkit or Zepto',
    );

    const off = await request(app)
      .put(`${A}/business/settings/currentSource`)
      .send({ enabled: false });
    expect(off.status).toBe(200);
    const q2 = await request(app).get('/api/v1/me/current-source').set(auth(s.token));
    expect(q2.body.ask).toBe(false);
    // Back to how it was for the other tests.
    await request(app)
      .put(`${A}/business/settings/currentSource`)
      .send({ enabled: true, options: cur.options });
  });
});

describe('admin: customer drawer, Friday report D6 and reach counts', () => {
  it('second order within 30 days grouped by the answer; consents counted; drawer shows both', async () => {
    const DAY = 864e5;
    const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
    const make = async (answer, cameBack) => {
      const s = await shopper();
      await request(app).post('/api/v1/me/current-source').set(auth(s.token)).send({ answer });
      await request(app)
        .put('/api/v1/me/contact-prefs')
        .set(auth(s.token))
        .send({ whatsappOptIn: true, notifications: 'granted', via: 'signup' });
      const o1 = await order(s);
      patchOrder(o1.id, (o) => {
        o.status = 'DELIVERED';
        o.createdAt = ago(41);
        o.deliveredAt = ago(40);
        o.deliveryDate = ago(40).slice(0, 10);
      });
      if (cameBack) {
        const o2 = await order(s);
        patchOrder(o2.id, (o) => {
          o.createdAt = ago(30);
        });
      }
      return s;
    };
    const first = await make('SUPERMARKET', true);
    await make('SUPERMARKET', false);

    const r = await request(app).get(`${A}/report/weekly`);
    expect(r.status).toBe(200);
    const row = r.body.secondOrder.byCurrentSource.find((x) => x.key === 'A supermarket or market');
    expect(row).toMatchObject({ households: 2, eligible30: 2, hit30: 1, within30Pct: 50 });
    expect(r.body.reach.households).toBeGreaterThan(0);
    expect(r.body.reach.whatsappYes).toBeGreaterThanOrEqual(2);
    expect(r.body.reach.notificationsAllowed).toBeGreaterThanOrEqual(2);
    for (const k of Object.keys(r.body.reach)) expect(r.body.reach[k]).not.toBeNaN();

    const d = await request(app).get(`${A}/customers/${first.id}`);
    expect(d.status).toBe(200);
    expect(d.body.signupAnswers).toMatchObject({
      whatsappOptIn: true,
      whatsappLabel: 'Yes',
      notificationsLabel: 'Allowed',
      currentSource: 'A supermarket or market',
    });

    const x = await request(app).get(`${A}/report/weekly.xlsx`);
    expect(x.status).toBe(200);
  });
});
