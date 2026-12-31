/**
 * Microgreens admin setup (M2, M3) — the catalogue/settings endpoints, and that an owner's edit is
 * what a household then sees and pays. In test env adminAuth grants SUPER_ADMIN with no header.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { _reset: resetAdmin } = await import('../src/microgreens-admin-store.js');
const { _reset: resetSubs, joinWaitlist, markLapsed } = await import(
  '../src/subscription-store.js'
);

beforeEach(() => {
  resetAdmin();
  resetSubs();
});

async function login(mobile) {
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

// Enrol is now two-step: POST /subscriptions mints a payment intent and the subscription is created
// only when /payments/verify captures it. Razorpay is off in test, so { paymentId, success: true }
// captures with no signature.
async function enrollAndPay(token, planId, sizeKey) {
  const e = await request(app)
    .post('/api/v1/subscriptions')
    .set(bearer(token))
    .send({ planId, sizeKey });
  await request(app)
    .post('/api/v1/payments/verify')
    .set(bearer(token))
    .send({ paymentId: e.body.paymentIntent.paymentId, success: true });
  const mine = await request(app).get('/api/v1/subscriptions/mine').set(bearer(token));
  return mine.body.subscriptions[0];
}

describe('admin catalogue (M2) & settings (M3)', () => {
  it('returns the four packs, the settings and the community list', async () => {
    const r = await request(app).get('/api/v1/admin/microgreens/catalog');
    expect(r.status).toBe(200);
    expect(r.body.packs.map((p) => p.id)).toEqual([
      'daily-wellness',
      'immunity-antioxidant',
      'diabetic-wellness',
      'ultimate-wellness',
    ]);
    expect(r.body.settings).toMatchObject({
      boxesTotal: 4,
      leadDays: 10,
      noticeDays: 10,
      capNewPerDay: 10,
      capActive: 100,
    });
    expect(Array.isArray(r.body.communities)).toBe(true);
    expect(r.body.packs[0].isActive).toBe(true);
  });

  it('edits a pack price, and the household sees and is charged the new price', async () => {
    const put = await request(app)
      .put('/api/v1/admin/microgreens/plans/daily-wellness')
      .send({ prices: { single: 99900 } });
    expect(put.status).toBe(200);
    expect(put.body.pack.sizes.find((s) => s.key === 'single').pricePaise).toBe(99900);

    const token = await login('9700002001');
    const plans = await request(app).get('/api/v1/subscriptions/plans').set(bearer(token));
    const daily = plans.body.plans.find((p) => p.id === 'daily-wellness');
    expect(daily.sizes.find((s) => s.key === 'single').pricePaise).toBe(99900);

    // Enrol mints a payment intent for the new price (the subscription is created on capture). What
    // the household is asked to pay upfront is the owner's new price.
    const enrol = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'daily-wellness', sizeKey: 'single' });
    expect(Number(enrol.body.paymentIntent.amountPaise)).toBe(99900);
  });

  it('takes a pack off sale: it drops out of the household list and 404s on detail', async () => {
    await request(app)
      .put('/api/v1/admin/microgreens/plans/immunity-antioxidant')
      .send({ isActive: false });
    const token = await login('9700002002');
    const plans = await request(app).get('/api/v1/subscriptions/plans').set(bearer(token));
    expect(plans.body.plans.map((p) => p.id)).not.toContain('immunity-antioxidant');
    const detail = await request(app)
      .get('/api/v1/subscriptions/plans/immunity-antioxidant')
      .set(bearer(token));
    expect(detail.status).toBe(404);
    const enroll = await request(app)
      .post('/api/v1/subscriptions')
      .set(bearer(token))
      .send({ planId: 'immunity-antioxidant', sizeKey: 'single' });
    expect(enroll.status).toBe(422);
  });

  it('settings drive a new enrollment (lead days move the first box)', async () => {
    await request(app).put('/api/v1/admin/microgreens/settings').send({ leadDays: 3 });
    const token = await login('9700002003');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const first = sub.boxes[0].deliveryDate;
    const today = new Date().toISOString().slice(0, 10);
    const days = Math.round(
      (Date.parse(`${first}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000,
    );
    expect(days).toBe(3);
  });

  it('per-community on/off is stored (R21)', async () => {
    const cat = await request(app).get('/api/v1/admin/microgreens/catalog');
    const first = cat.body.communities[0].id;
    const put = await request(app)
      .put('/api/v1/admin/microgreens/plans/diabetic-wellness')
      .send({ communities: [first] });
    expect(put.body.pack.communities).toEqual([first]);
  });

  it('validates: empty body, bad price, unknown pack, out-of-range setting', async () => {
    expect(
      (await request(app).put('/api/v1/admin/microgreens/plans/daily-wellness').send({})).status,
    ).toBe(422);
    expect(
      (
        await request(app)
          .put('/api/v1/admin/microgreens/plans/daily-wellness')
          .send({ prices: { single: -1 } })
      ).status,
    ).toBe(422);
    expect(
      (await request(app).put('/api/v1/admin/microgreens/plans/nope').send({ isActive: true }))
        .status,
    ).toBe(404);
    expect(
      (await request(app).put('/api/v1/admin/microgreens/settings').send({ leadDays: 999 })).status,
    ).toBe(422);
    expect((await request(app).put('/api/v1/admin/microgreens/settings').send({})).status).toBe(
      422,
    );
  });

  it('persists the add-on switch, non-delivery days and grow days (M11/R3/R15)', async () => {
    // These four were silently dropped before — the route's Zod body omitted them, so the admin
    // UI could toggle them but the change never reached the store. They must now round-trip.
    const put = await request(app).put('/api/v1/admin/microgreens/settings').send({
      addOnNoMinimum: false,
      nonDeliveryWeekdays: [0, 3],
      nonDeliveryDates: ['2027-01-26'],
      growDays: 9,
    });
    expect(put.status).toBe(200);
    expect(put.body.settings).toMatchObject({
      addOnNoMinimum: false,
      nonDeliveryWeekdays: [0, 3],
      nonDeliveryDates: ['2027-01-26'],
      growDays: 9,
    });
    // and a fresh read confirms they stuck
    const cat = await request(app).get('/api/v1/admin/microgreens/catalog');
    expect(cat.body.settings).toMatchObject({
      addOnNoMinimum: false,
      nonDeliveryWeekdays: [0, 3],
      nonDeliveryDates: ['2027-01-26'],
      growDays: 9,
    });
  });
});

describe('microgreens photos (M14a)', () => {
  const PACK_IMG = 'https://img.fooducia.in/mg-daily.webp';
  const GREEN_IMG = 'https://img.fooducia.in/mg-broccoli.webp';

  it('catalogue carries every green and a null pack photo before any upload', async () => {
    const r = await request(app).get('/api/v1/admin/microgreens/catalog');
    expect(r.status).toBe(200);
    expect(r.body.greens).toHaveLength(16); // 12 original + coriander, green/red amaranth, red radish (MicroVibe)
    expect(r.body.greens.every((g) => g.image === null)).toBe(true);
    expect(r.body.packs.every((p) => p.image === null)).toBe(true);
  });

  it('a pack photo the owner sets shows on the household plan card and detail', async () => {
    const put = await request(app)
      .put('/api/v1/admin/microgreens/plans/daily-wellness')
      .send({ image: PACK_IMG });
    expect(put.status).toBe(200);
    expect(put.body.pack.image).toBe(PACK_IMG);

    const token = await login('9700002010');
    const plans = await request(app).get('/api/v1/subscriptions/plans').set(bearer(token));
    expect(plans.body.plans.find((p) => p.id === 'daily-wellness').image).toBe(PACK_IMG);
    const detail = await request(app)
      .get('/api/v1/subscriptions/plans/daily-wellness')
      .set(bearer(token));
    expect(detail.body.plan.image).toBe(PACK_IMG);

    // Clearing it with null removes the photo again.
    await request(app).put('/api/v1/admin/microgreens/plans/daily-wellness').send({ image: null });
    const after = await request(app)
      .get('/api/v1/subscriptions/plans/daily-wellness')
      .set(bearer(token));
    expect(after.body.plan.image).toBeNull();
  });

  it('a green photo shows in What’s inside and in this week’s greens', async () => {
    const put = await request(app)
      .put('/api/v1/admin/microgreens/greens/broccoli')
      .send({ image: GREEN_IMG });
    expect(put.status).toBe(200);
    expect(put.body.green.image).toBe(GREEN_IMG);

    const token = await login('9700002011');
    const detail = await request(app)
      .get('/api/v1/subscriptions/plans/daily-wellness')
      .set(bearer(token));
    expect(detail.body.plan.greens.find((g) => g.key === 'broccoli').image).toBe(GREEN_IMG);

    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const greens = sub.thisWeeksGreens;
    expect(greens.find((g) => g.key === 'broccoli').image).toBe(GREEN_IMG);
  });

  it('validates: unknown green 404s, a non-URL photo is rejected, empty body 422s', async () => {
    expect(
      (await request(app).put('/api/v1/admin/microgreens/greens/nope').send({ image: GREEN_IMG }))
        .status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .put('/api/v1/admin/microgreens/greens/broccoli')
          .send({ image: 'not-a-url' })
      ).status,
    ).toBe(422);
    expect(
      (await request(app).put('/api/v1/admin/microgreens/greens/broccoli').send({})).status,
    ).toBe(422);
    expect(
      (
        await request(app)
          .put('/api/v1/admin/microgreens/plans/daily-wellness')
          .send({ image: 'nope' })
      ).status,
    ).toBe(422);
  });
});

const walletPaise = async (token) =>
  Number((await request(app).get('/api/v1/wallet').set(bearer(token))).body.balancePaise);

// Every box across all subs in a wide window, so all four of a fresh sub are visible.
async function allBoxes(subId) {
  const r = await request(app).get('/api/v1/admin/microgreens/boxes?from=2020-01-01&to=2100-01-01');
  return r.body.boxes.filter((b) => !subId || b.subscriptionId === subId);
}

describe('admin box tracking (M12 / M19)', () => {
  it('lists every box by date with the household and a stage', async () => {
    const token = await login('9700002060');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const boxes = await allBoxes(sub.id);
    expect(boxes).toHaveLength(4);
    expect(boxes[0]).toMatchObject({
      subscriptionId: sub.id,
      stage: 'Scheduled',
      customerMobile: expect.stringContaining('9700002060'),
    });
    expect(boxes.map((b) => b.boxNumber)).toEqual([1, 2, 3, 4]);
  });

  it('walks a box forward along the tracker and refuses a backward or skipping jump', async () => {
    const token = await login('9700002061');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const b = (await allBoxes(sub.id))[0];
    const url = `/api/v1/admin/microgreens/boxes/${sub.id}/${b.boxId}/stage`;

    expect((await request(app).post(url).send({ stage: 'Sown' })).status).toBe(200);
    expect((await request(app).post(url).send({ stage: 'Harvested' })).status).toBe(200);
    // Can't go back to Sown, and the pill now reads "Harvested".
    expect((await request(app).post(url).send({ stage: 'Sown' })).status).toBe(409);
    const after = (await allBoxes(sub.id)).find((x) => x.boxId === b.boxId);
    expect(after.stage).toBe('Harvested');

    expect((await request(app).post(url).send({ stage: 'OnWay' })).status).toBe(200);
    expect((await request(app).post(url).send({ stage: 'Delivered' })).status).toBe(200);
  });

  it('a Sown box reads as "Growing" until it is harvested (M12)', async () => {
    const token = await login('9700002062');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const b = (await allBoxes(sub.id))[0];
    await request(app)
      .post(`/api/v1/admin/microgreens/boxes/${sub.id}/${b.boxId}/stage`)
      .send({ stage: 'Sown' });
    const after = (await allBoxes(sub.id)).find((x) => x.boxId === b.boxId);
    expect(after.stage).toBe('Sown');
    expect(after.stageLabel).toBe('Growing');
  });

  it('moves a box to a new date with a stored reason', async () => {
    const token = await login('9700002063');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const b = (await allBoxes(sub.id))[0];
    const r = await request(app)
      .post(`/api/v1/admin/microgreens/boxes/${sub.id}/${b.boxId}/move`)
      .send({ deliveryDate: '2099-03-01', reason: 'no delivery that day' });
    expect(r.status).toBe(200);
    const after = (await allBoxes(sub.id)).find((x) => x.boxId === b.boxId);
    expect(after.deliveryDate).toBe('2099-03-01');
    // A bad date is refused.
    expect(
      (
        await request(app)
          .post(`/api/v1/admin/microgreens/boxes/${sub.id}/${b.boxId}/move`)
          .send({ deliveryDate: 'soon' })
      ).status,
    ).toBe(422);
  });

  it("skips a box: it leaves the household's owed count", async () => {
    const token = await login('9700002064');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const b = (await allBoxes(sub.id))[0];
    await request(app)
      .post(`/api/v1/admin/microgreens/boxes/${sub.id}/${b.boxId}/skip`)
      .send({ reason: 'crop failure' });
    const mine = await request(app).get('/api/v1/subscriptions/mine').set(bearer(token));
    expect(mine.body.subscriptions[0].boxesLeft).toBe(3);
    const after = (await allBoxes(sub.id)).find((x) => x.boxId === b.boxId);
    expect(after.stage).toBe('Skipped');
  });

  it('refunds one box to the wallet, once, and refuses a second refund', async () => {
    const token = await login('9700002065');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single'); // 120000 → 30000/box
    const before = await walletPaise(token);
    const b = (await allBoxes(sub.id))[0];
    const url = `/api/v1/admin/microgreens/boxes/${sub.id}/${b.boxId}/refund`;

    const r = await request(app).post(url).send({ reason: 'late tray' });
    expect(r.status).toBe(200);
    expect(r.body.refundPaise).toBe(30000);
    expect(await walletPaise(token)).toBe(before + 30000);

    // Second attempt is refused and never double-credits.
    expect((await request(app).post(url).send({ reason: 'again' })).status).toBe(409);
    expect(await walletPaise(token)).toBe(before + 30000);
  });

  it('adds a replacement box at the end of the run (M13/R25)', async () => {
    const token = await login('9700002066');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    const b = (await allBoxes(sub.id))[0];
    const r = await request(app)
      .post(`/api/v1/admin/microgreens/boxes/${sub.id}/${b.boxId}/replace`)
      .send({ reason: 'damaged box' });
    expect(r.status).toBe(200);
    const boxes = await allBoxes(sub.id);
    expect(boxes).toHaveLength(5);
    expect(boxes[boxes.length - 1].boxNumber).toBe(5);
  });

  it('exports the box list as CSV', async () => {
    const token = await login('9700002067');
    await enrollAndPay(token, 'daily-wellness', 'single');
    const r = await request(app).get(
      '/api/v1/admin/microgreens/boxes.csv?from=2020-01-01&to=2099-01-01',
    );
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.text.split('\n')[0]).toContain('deliveryDate');
  });

  it('404s for an unknown subscription or box', async () => {
    expect(
      (
        await request(app)
          .post('/api/v1/admin/microgreens/boxes/nope/nope/stage')
          .send({ stage: 'Sown' })
      ).status,
    ).toBe(404);
  });
});

describe('microgreens dashboard (M21)', () => {
  it('counts active subscriptions by pack and size, and value', async () => {
    const token = await login('9700002070');
    await enrollAndPay(token, 'daily-wellness', 'couple'); // 240000
    const r = await request(app).get('/api/v1/admin/microgreens/dashboard');
    expect(r.status).toBe(200);
    expect(r.body.totals.active).toBeGreaterThanOrEqual(1);
    expect(r.body.totals.monthlyValuePaise).toBeGreaterThanOrEqual(240000);
    expect(Object.keys(r.body.byPack).length).toBeGreaterThanOrEqual(1);
    expect(r.body.bySize.couple).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(r.body.boxesDue)).toBe(true);
    // Honest about what needs engines not yet built.
    expect(r.body.renewalRate).toBeNull();
  });

  it('a cancelled subscription shows up under cancels by reason', async () => {
    const token = await login('9700002071');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    await request(app).delete(`/api/v1/subscriptions/${sub.id}`).set(bearer(token));
    const r = await request(app).get('/api/v1/admin/microgreens/dashboard');
    expect(r.body.statusCounts.Cancelled).toBeGreaterThanOrEqual(1);
    expect(r.body.cancelReasons['not_given']).toBeGreaterThanOrEqual(1);
  });

  it('computes the renewal rate once a subscription has faced the decision (M21/R12)', async () => {
    // Before this fix renewalRate was hard-coded null with a stale "engine not built" comment.
    const token = await login('9700002072');
    const sub = await enrollAndPay(token, 'daily-wellness', 'single');
    markLapsed(sub.id); // it reached the month-1 decision and did not renew
    const r = await request(app).get('/api/v1/admin/microgreens/dashboard');
    expect(r.body.renewalRate).toBe(0); // 0 of 1 eligible renewed — a number, no longer null
    expect(r.body.renewalCounts).toMatchObject({ renewed: 0, lapsed: 1, eligible: 1 });
  });
});

describe('admin subscribers list (manual fulfillment)', () => {
  it('shows a paid subscription with the household details ops need to deliver', async () => {
    const token = await login('9700002050');
    const sub = await enrollAndPay(token, 'daily-wellness', 'couple');

    const r = await request(app).get('/api/v1/admin/microgreens/subscriptions');
    expect(r.status).toBe(200);
    const row = r.body.subscriptions.find((s) => s.id === sub.id);
    expect(row).toBeTruthy();
    expect(row.customerMobile).toContain('9700002050');
    expect(row.planName).toMatch(/daily wellness/i);
    expect(row.sizeKey).toBe('couple');
    expect(row.status).toBe('Active');
    expect(row.paidPaise).toBe(240000);
    expect(row.boxesLeft).toBe(4);
    expect(row.boxesTotal).toBe(4);
    expect(row.nextDeliveryDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('reports R20 capacity and the standing waitlist, enriched with household details', async () => {
    joinWaitlist('cust_wait_1', { planId: 'daily-wellness', sizeKey: 'single' });

    const r = await request(app).get('/api/v1/admin/microgreens/subscriptions');
    expect(r.status).toBe(200);
    expect(r.body.capacity).toMatchObject({ full: expect.any(Boolean) });
    expect(r.body.capacity).toHaveProperty('active');
    expect(Array.isArray(r.body.waitlist)).toBe(true);
    const w = r.body.waitlist.find((x) => x.customerId === 'cust_wait_1');
    expect(w).toBeTruthy();
    expect(w.planName).toMatch(/daily wellness/i);
    expect(w).toHaveProperty('customerMobile');
    expect(w).toHaveProperty('at');
  });
});
