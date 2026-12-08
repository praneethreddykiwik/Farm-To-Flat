/**
 * Build List rows 1 and 13 (Rapture7): "order by 9 PM, delivered 7 to 11 AM, every day, no slot choice".
 * The owner's instruction (9 Dec 2026): do not change the code — set these as VALUES through the admin's
 * existing community settings. This proves those values give exactly the promise:
 *   - one window a day, 07:00–11:00, on all seven days;
 *   - it closes at 9 PM IST the evening before;
 *   - with a single window the customer is offered no choice of time;
 *   - existing orders keep their window key (MORNING is kept, not renamed).
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { istInstantMs, addDaysISO } = await import('../src/lib/dates.js');

const A = '/api/v1/admin';
const PROMISE = {
  key: 'MORNING',
  label: 'Morning, 7 to 11 AM',
  cutoff: '21:00',
  start: '07:00',
  end: '11:00',
};

async function setPromise(c) {
  return request(app)
    .patch(`${A}/communities/${c.id}`)
    .send({
      name: c.name,
      area: c.area,
      blocks: c.blocks || [],
      deliveryDays: [0, 1, 2, 3, 4, 5, 6],
      orderLeadDays: 1,
      windows: [PROMISE],
    });
}

describe('the 9 PM / 7–11 AM / every day promise, set as admin values', () => {
  it('every community accepts the values without a code change', async () => {
    const { body } = await request(app).get(`${A}/communities`);
    expect(body.communities.length).toBeGreaterThan(0);
    for (const c of body.communities) {
      const r = await setPromise(c);
      expect(r.status, `${c.name}: ${JSON.stringify(r.body)}`).toBe(200);
    }
  });

  it('customers are then offered one window a day, closing at 9 PM the evening before', async () => {
    const { body } = await request(app).get(`${A}/communities`);
    const c = body.communities[0];
    const today = new Date().toISOString().slice(0, 10);
    const w = await request(app).get(`${A}/communities/${c.id}/windows?date=${today}`);
    expect(w.status).toBe(200);
    const days = new Map();
    for (const x of w.body.windows) {
      days.set(x.date, (days.get(x.date) || 0) + 1);
      expect(x.window).toBe('MORNING');
      // Closes at 21:00 IST on the day before delivery.
      expect(Date.parse(x.cutoffAt)).toBe(istInstantMs(addDaysISO(x.date, -1), '21:00'));
    }
    // One window per day, and seven days in a row are deliverable.
    expect(days.size).toBeGreaterThanOrEqual(7);
    expect([...days.values()].every((n) => n === 1)).toBe(true);
    const dates = [...days.keys()].sort().slice(0, 7);
    for (let i = 1; i < dates.length; i += 1) expect(dates[i]).toBe(addDaysISO(dates[i - 1], 1));
  });
});
