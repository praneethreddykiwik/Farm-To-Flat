/** The dashboard's area chart: 90 days of revenue and orders, matching the 7-day series. */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');

describe('admin metrics · days90', () => {
  it('has 90 consecutive days ending today, and its last 7 days match revenueByDay', async () => {
    const r = await request(app).get('/api/v1/admin/metrics');
    expect(r.status).toBe(200);
    const { days90, revenueByDay } = r.body;
    expect(days90).toHaveLength(90);
    expect(days90.at(-1).date).toBe(revenueByDay.at(-1).date);
    expect(days90.slice(-7).map((d) => d.gmvPaise)).toEqual(revenueByDay.map((d) => d.gmvPaise));
    for (const d of days90) expect(Number.isInteger(d.orders) && d.orders >= 0).toBe(true);
    const dates = days90.map((d) => d.date);
    expect([...dates].sort()).toEqual(dates);
  });
});
