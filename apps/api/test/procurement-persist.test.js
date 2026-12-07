/**
 * The buyer's "already bought" ticks and the prices actually paid are kept in the ops table, so a
 * deploy in the middle of the morning no longer wipes the checklist and the approval queue.
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const ops = await import('../src/ops-store.js');
const store = await import('../src/store.js');

const A = '/api/v1/admin';
const LIST = `${A}/procurement?date=all`;
const linesOf = (body) => body.byCategory.flatMap((g) => g.items);

describe('procurement state is stored, not just remembered', () => {
  it('a tick is written to the ops store and read back on the buy list', async () => {
    const list = await request(app).get(LIST);
    expect(list.status).toBe(200);
    const line = linesOf(list.body)[0];
    expect(line).toBeTruthy();
    const date = 'all';

    const mark = await request(app)
      .post(`${A}/procurement/mark`)
      .send({ productId: line.productId, ...(date ? { date } : {}), procured: true });
    expect(mark.status).toBe(200);

    // In the store that is loaded from the database at boot, under a stable key.
    const key = `${date || 'all'}|${line.productId}`;
    expect(ops.getOps('procuredMark', key)?.procured).toBe(true);
    expect(store.isProcured(date || 'all', line.productId)).toBe(true);

    const again = await request(app).get(LIST);
    expect(linesOf(again.body).find((l) => l.productId === line.productId).procured).toBe(true);

    await request(app)
      .post(`${A}/procurement/mark`)
      .send({ productId: line.productId, ...(date ? { date } : {}), procured: false });
    const cleared = await request(app).get(LIST);
    expect(linesOf(cleared.body).find((l) => l.productId === line.productId).procured).toBe(false);
  });

  it('a paid price waiting for approval is stored, listed, and decided once', async () => {
    const list = await request(app).get(LIST);
    const line = linesOf(list.body)[1] || linesOf(list.body)[0];
    const date = 'all';
    const paid = Math.max(100, Number(line.procureCostPaise || 1000) * 3); // far outside any buffer

    const cost = await request(app)
      .post(`${A}/procurement/cost`)
      .send({ productId: line.productId, ...(date ? { date } : {}), actualCostPaise: paid });
    expect(cost.status).toBe(201);
    expect(cost.body.record.status).toBe('NEEDS_APPROVAL');
    expect(cost.body.record).not.toHaveProperty('id');

    const key = `${date || 'all'}|${line.productId}`;
    expect(ops.getOps('procurementCost', key)?.actualCostPaise).toBe(paid);

    const queue = await request(app).get(`${A}/procurement/approvals`);
    expect(queue.body.approvals.some((a) => a.productId === line.productId)).toBe(true);

    const ok = await request(app)
      .post(`${A}/procurement/approve`)
      .send({ productId: line.productId, ...(date ? { date } : {}), decision: 'APPROVE' });
    expect(ok.status).toBe(200);
    expect(ops.getOps('procurementCost', key)?.status).toBe('APPROVED');
    const after = await request(app).get(`${A}/procurement/approvals`);
    expect(after.body.approvals.some((a) => a.productId === line.productId)).toBe(false);
  });
});
