/**
 * Rapture7 WP-9 — reminder test A/B (Build List row 11).
 *   - Off by default: everyone is design A.
 *   - Switched on: households that join after the start alternate A, B; the design is stored and
 *     recorded on the assignment event and on every send.
 *   - Design B gets no 1 PM / 5 PM reminder; without chosen mornings only the 8 PM one; with chosen
 *     mornings none of the three (the evening-before basket push is its reminder).
 *   - One switch moves everyone to the winner. D5 reports A against B.
 */
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { getOps, saveSettings, SETTINGS_DEFAULTS } = await import('../src/ops-store.js');
const { listEvents } = await import('../src/lib/events.js');
const { reminderDesignFor, runReminderSlot } = await import('../src/lib/reminders.js');
const { addDaysISO, istInstantMs, todayISO } = await import('../src/lib/dates.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
let seq = 0;
async function household() {
  const mobile = `93663${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  const token = v.body.accessToken;
  const me = await request(app).get('/api/v1/me').set(auth(token));
  await request(app)
    .post('/api/v1/devices')
    .set(auth(token))
    .send({ expoPushToken: `ExponentPushToken[ab${mobile}]` });
  return { token, id: me.body.customer.id };
}
const setRem = (body) => request(app).put(`${A}/business/settings/cutoffReminders`).send(body);
afterAll(() => saveSettings('cutoffReminders', { abTestEnabled: false, abWinner: null }));

describe('WP-9 reminder test A/B', () => {
  it('is off by default and everyone is design A', async () => {
    expect(SETTINGS_DEFAULTS.cutoffReminders.abTestEnabled).toBe(false);
    const h = await household();
    expect(reminderDesignFor(h.id)).toBe('A');
    expect(getOps('reminderDesign', h.id)).toBeFalsy();
  });

  it('alternates new households, stores the design, and B skips the A reminders', async () => {
    const before = await household(); // joined before the test: stays A, not in the test
    const r = await setRem({ abTestEnabled: true });
    expect(r.status).toBe(200);
    expect(r.body.settings.abTestStartedAt).toBeTruthy();
    await new Promise((res) => setTimeout(res, 5));
    const hs = [await household(), await household(), await household(), await household()];
    const designs = hs.map((h) => reminderDesignFor(h.id));
    expect(designs.filter((d) => d === 'A').length).toBe(2);
    expect(designs.filter((d) => d === 'B').length).toBe(2);
    expect(reminderDesignFor(before.id)).toBe('A');
    expect(getOps('reminderDesign', before.id)).toBeFalsy();
    for (const h of hs) {
      expect(getOps('reminderDesign', h.id).design).toBe(reminderDesignFor(h.id)); // stable
      const ev = listEvents({ name: 'reminder_design_assigned' }).find(
        (e) => e.customerId === h.id,
      );
      expect(['A', 'B']).toContain(ev.props.design);
    }

    // A day far away so the slot markers are fresh.
    const day = addDaysISO(todayISO(), 70);
    await runReminderSlot('lunch', istInstantMs(day, '13:01'));
    await runReminderSlot('evening', istInstantMs(day, '20:01'));
    const sent = listEvents({ name: 'cutoff_reminder_sent', toMs: Infinity });
    for (const h of hs) {
      const mine = sent.filter((e) => e.customerId === h.id && e.at.startsWith(day));
      const slots = mine.map((e) => e.props.slot).sort();
      if (reminderDesignFor(h.id) === 'A') expect(slots).toEqual(['evening', 'lunch']);
      else expect(slots).toEqual(['evening']); // no chosen mornings: the 8 PM one only
      for (const e of mine) expect(e.props.design).toBe(reminderDesignFor(h.id));
    }
    // A B household that chose mornings gets none of the three.
    const b = hs.find((h) => reminderDesignFor(h.id) === 'B');
    await request(app)
      .put('/api/v1/nudges/prefs')
      .set(auth(b.token))
      .send({ days: [1, 3] });
    const day2 = addDaysISO(day, 1);
    await runReminderSlot('evening', istInstantMs(day2, '20:01'));
    expect(
      listEvents({ name: 'cutoff_reminder_sent', toMs: Infinity }).some(
        (e) => e.customerId === b.id && e.at.startsWith(day2),
      ),
    ).toBe(false);

    // D5 is in Insights.
    const ins = await request(app).get(`${A}/insights`);
    expect(ins.body.habit.reminderTest).toMatchObject({ enabled: true, winner: null });
    expect(ins.body.habit.reminderTest.A.households).toBeGreaterThanOrEqual(2);
    expect(ins.body.habit.reminderTest.B.households).toBeGreaterThanOrEqual(2);
    expect(ins.body.habit.tomorrowBasket.byDesign).toBeTruthy();

    // One switch: everyone on the winner.
    await setRem({ abWinner: 'A' });
    for (const h of hs) expect(reminderDesignFor(h.id)).toBe('A');
    expect((await setRem({ abWinner: 'C' })).status).toBe(422);
  });
});
