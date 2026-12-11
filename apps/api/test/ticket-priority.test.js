/**
 * Build list row 31, ticket priority: payment or refund, app problems and quality answered first
 * (the same day), suggestions within 30 days, with the first-reply and resolution times stored.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { replyDueAt, ticketTiming, byUrgency, TICKET_PRIORITY, TICKET_CATEGORIES } = await import(
  '../src/lib/tickets.js'
);

const auth = (t) => ({ Authorization: `Bearer ${t}` });
const A = '/api/v1/admin';
let seq = 0;
async function shopper() {
  const mobile = `93491${String(++seq).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}
const raise = (token, category) =>
  request(app)
    .post('/api/v1/support/tickets')
    .set(auth(token))
    .send({ category, message: `A ${category} problem for the priority test.` });

describe('ticket priority (row 31)', () => {
  it('every category has a priority, and the three first-answer ones are HIGH', () => {
    for (const c of Object.keys(TICKET_CATEGORIES)) expect(TICKET_PRIORITY[c]).toBeTruthy();
    expect(['PAYMENT', 'APP_PROBLEM', 'QUALITY'].map((c) => TICKET_PRIORITY[c])).toEqual([
      'HIGH',
      'HIGH',
      'HIGH',
    ]);
    expect(TICKET_PRIORITY.SUGGESTION).toBe('LOW');
  });

  it('"same day" ends at midnight India time; after 8 PM it is noon next day', () => {
    // 10:00 IST on 12 Dec -> due 23:59:59 IST 12 Dec
    expect(replyDueAt('2026-12-12T04:30:00.000Z', 'HIGH')).toBe('2026-12-12T18:29:59.000Z');
    // 21:30 IST on 12 Dec -> noon IST 13 Dec
    expect(replyDueAt('2026-12-12T16:00:00.000Z', 'HIGH')).toBe('2026-12-13T06:30:00.000Z');
    // 00:30 IST on 13 Dec (still 12 Dec in UTC) -> end of 13 Dec IST
    expect(replyDueAt('2026-12-12T19:00:00.000Z', 'HIGH')).toBe('2026-12-13T18:29:59.000Z');
    expect(replyDueAt('2026-12-12T04:30:00.000Z', 'NORMAL')).toBe('2026-12-14T04:30:00.000Z');
    expect(replyDueAt('2026-12-12T04:30:00.000Z', 'LOW')).toBe('2027-01-11T04:30:00.000Z');
  });

  it('reads the first reply from the thread for tickets made before this was stored', () => {
    const old = {
      category: 'PAYMENT',
      status: 'RESOLVED',
      createdAt: '2026-12-12T04:30:00.000Z',
      resolvedAt: '2026-12-12T10:30:00.000Z',
      messages: [
        { from: 'CUSTOMER', at: '2026-12-12T04:30:00.000Z' },
        { from: 'TEAM', at: '2026-12-12T06:00:00.000Z' },
      ],
    };
    const x = ticketTiming(old);
    expect(x.firstReplyMins).toBe(90);
    expect(x.resolutionMins).toBe(360);
    expect(x.reply).toBe('ON_TIME');
  });

  it('flags an unanswered ticket as overdue once its target passes', () => {
    const t = {
      category: 'QUALITY',
      status: 'OPEN',
      createdAt: '2026-12-12T04:30:00.000Z',
      messages: [{ from: 'CUSTOMER', at: '2026-12-12T04:30:00.000Z' }],
    };
    expect(ticketTiming(t, Date.parse('2026-12-12T12:00:00Z')).reply).toBe('WAITING');
    expect(ticketTiming(t, Date.parse('2026-12-13T01:00:00Z')).reply).toBe('OVERDUE');
  });

  it('sorts unanswered high-priority work first', () => {
    const base = { status: 'OPEN', createdAt: '2026-12-12T04:30:00.000Z', messages: [] };
    const list = [
      { ...base, id: 'idea', category: 'SUGGESTION' },
      { ...base, id: 'login', category: 'ACCOUNT' },
      { ...base, id: 'pay', category: 'PAYMENT' },
      { ...base, id: 'done', category: 'PAYMENT', status: 'RESOLVED', updatedAt: 'z' },
    ];
    expect(list.sort((a, b) => byUrgency(a, b)).map((t) => t.id)).toEqual([
      'pay',
      'login',
      'idea',
      'done',
    ]);
  });

  it('admin list carries priority and times; the first reply is stored once', async () => {
    const token = await shopper();
    const idea = (await raise(token, 'SUGGESTION')).body.ticket;
    const quality = (await raise(token, 'QUALITY')).body.ticket;
    expect(quality.categoryLabel).toBe('Quality of what I received');

    const list = await request(app).get(`${A}/tickets?status=OPEN`);
    const ids = list.body.tickets.map((t) => t.id);
    expect(ids.indexOf(quality.id)).toBeLessThan(ids.indexOf(idea.id));
    const row = list.body.tickets.find((t) => t.id === quality.id);
    expect(row.timing).toMatchObject({ priority: 'HIGH', reply: 'WAITING', firstReplyAt: null });
    expect(list.body.stats.map((s) => s.priority)).toEqual(['HIGH', 'NORMAL', 'LOW']);

    const r1 = await request(app).patch(`${A}/tickets/${quality.id}`).send({ reply: 'On it.' });
    const first = r1.body.ticket.timing.firstReplyAt;
    expect(first).toBeTruthy();
    expect(r1.body.ticket.timing.reply).toBe('ON_TIME');
    const r2 = await request(app)
      .patch(`${A}/tickets/${quality.id}`)
      .send({ reply: 'Refunded to your wallet.', status: 'RESOLVED' });
    expect(r2.body.ticket.timing.firstReplyAt).toBe(first);
    expect(r2.body.ticket.timing.resolutionMins).not.toBeNull();

    // The customer never sees the internal timing or who replied.
    const mine = await request(app).get(`/api/v1/support/tickets/${quality.id}`).set(auth(token));
    expect(mine.body.ticket.timing).toBeUndefined();
    expect(mine.body.ticket.firstReplyAt).toBeUndefined();
  });
});
