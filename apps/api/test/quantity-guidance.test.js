/** Build list row 30: weekly quantity per product, behind a switch that starts OFF. */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { listProducts } = await import('../src/store.js');

const S = '/api/v1/admin/business/settings/quantityGuidance';

describe('quantity guidance (row 30)', () => {
  it('is off by default and the app gets nothing', async () => {
    const r = await request(app).get('/api/v1/support');
    expect(r.body.features.quantity).toEqual({ enabled: false, weekly: {} });
  });

  it('figures saved while off stay hidden; switching on sends only real products above zero', async () => {
    const [a, b] = listProducts();
    const saved = await request(app)
      .put(S)
      .send({ weekly: { [a.id]: 0.5, [b.id]: 0, no_such_product: 2 } });
    expect(saved.status).toBe(200);
    expect((await request(app).get('/api/v1/support')).body.features.quantity.enabled).toBe(false);
    await request(app).put(S).send({ enabled: true });
    const on = (await request(app).get('/api/v1/support')).body.features.quantity;
    expect(on).toEqual({ enabled: true, weekly: { [a.id]: 0.5 } });
    await request(app).put(S).send({ enabled: false });
  });

  it('refuses bad figures', async () => {
    const [a] = listProducts();
    expect(
      (
        await request(app)
          .put(S)
          .send({ weekly: { [a.id]: -1 } })
      ).status,
    ).toBe(422);
    expect(
      (
        await request(app)
          .put(S)
          .send({ weekly: { [a.id]: 99 } })
      ).status,
    ).toBe(422);
    expect(
      (
        await request(app)
          .put(S)
          .send({ weekly: { 'bad id!': 1 } })
      ).status,
    ).toBe(422);
  });
});
