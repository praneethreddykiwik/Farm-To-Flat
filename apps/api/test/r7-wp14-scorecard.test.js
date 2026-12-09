/**
 * Rapture7 WP-14 — item scorecard: five measures, four suggested groups, 4-week trials with a
 * recorded decision, and the sheet in the weekly workbook.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { groupOf, trialView } = await import('../src/lib/scorecard.js');
const { listEvents } = await import('../src/lib/events.js');

const A = '/api/v1/admin';
const cfg = { middleOrdersPerWeek: 3, targetMarginPct: 25, repeatSharePct: 40 };
const row = (o) => ({
  orders: 5,
  ordersPerWeek: 5,
  households: 4,
  repeatBuyers: 0,
  revenuePaise: 10000,
  marginAfterWastagePct: 30,
  trial: null,
  ...o,
});

describe('WP-14 groups', () => {
  it('sorts items into the four groups', () => {
    expect(groupOf(row({}), cfg)).toBe('KEEP');
    expect(groupOf(row({ marginAfterWastagePct: 10 }), cfg)).toBe('REPRICE');
    expect(groupOf(row({ ordersPerWeek: 1 }), cfg)).toBe('PROMOTE');
    expect(groupOf(row({ ordersPerWeek: 1, marginAfterWastagePct: 10 }), cfg)).toBe('DROP');
    // Few buy it and the margin is thin, but households come back for it.
    expect(
      groupOf(row({ ordersPerWeek: 1, marginAfterWastagePct: 10, repeatBuyers: 2 }), cfg),
    ).toBe('PROMOTE');
    // On a running trial: not dropped before the decision.
    expect(
      groupOf(
        row({ orders: 0, ordersPerWeek: 0, revenuePaise: 0, trial: { state: 'RUNNING' } }),
        cfg,
      ),
    ).toBe('PROMOTE');
  });

  it('a trial is due after its weeks', () => {
    const t = { startedAt: '2026-11-01T00:00:00.000Z', weeks: 4 };
    expect(trialView(t, Date.parse('2026-11-20T00:00:00Z')).state).toBe('RUNNING');
    expect(trialView(t, Date.parse('2026-11-30T00:00:00Z')).state).toBe('DUE');
    expect(trialView({ ...t, decision: 'KEEP' }).state).toBe('DECIDED');
  });
});

describe('WP-14 routes', () => {
  it('scores every active item with the five measures', async () => {
    const r = await request(app).get(`${A}/insights/scorecard?from=2026-11-01&to=2026-12-31`);
    expect(r.status).toBe(200);
    expect(r.body.groups.map((g) => g.key)).toEqual(['KEEP', 'REPRICE', 'PROMOTE', 'DROP']);
    expect(r.body.items.length).toBeGreaterThan(0);
    expect(r.body.items[0]).toEqual(
      expect.objectContaining({
        ordersPerWeek: expect.any(Number),
        households: expect.any(Number),
        repeatBuyers: expect.any(Number),
        wastagePaise: expect.any(String),
        group: expect.stringMatching(/^(KEEP|REPRICE|PROMOTE|DROP)$/),
      }),
    );
  });

  it('starts a trial once, then records the decision', async () => {
    const { body } = await request(app).get(`${A}/products`);
    const id = body.products[0].id;
    expect(
      (await request(app).post(`${A}/products/${id}/trial`).send({ decision: 'KEEP' })).status,
    ).toBe(409);
    const s = await request(app).post(`${A}/products/${id}/trial`).send({});
    expect(s.status).toBe(201);
    expect(s.body.trial).toMatchObject({ state: 'RUNNING', weeks: 4 });
    expect((await request(app).post(`${A}/products/${id}/trial`).send({})).status).toBe(200);
    const d = await request(app)
      .post(`${A}/products/${id}/trial`)
      .send({ decision: 'REPRICE', note: 'Bundle with methi' });
    expect(d.body.trial).toMatchObject({ state: 'DECIDED', decision: 'REPRICE' });
    const sc = await request(app).get(`${A}/insights/scorecard?from=2026-11-01&to=2026-12-31`);
    expect(sc.body.items.find((x) => x.id === id).trial.decision).toBe('REPRICE');
    const ev = listEvents({ name: 'item_trial_set', toMs: Infinity }).filter(
      (e) => e.props.product_id === id,
    );
    expect(ev.map((e) => e.props.action).sort()).toEqual(['DECIDE', 'START']);
    expect((await request(app).post(`${A}/products/nope/trial`).send({})).status).toBe(404);
  });

  it('puts the scorecard in the weekly workbook', async () => {
    const r = await request(app)
      .get(`${A}/report/weekly.xlsx`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(r.status).toBe(200);
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.body);
    expect(wb.getWorksheet('Item scorecard')).toBeTruthy();
  });
});
