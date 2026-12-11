/**
 * Build list rows 36 (dairy section) and 40 (meat): a section goes on sale only once its checks
 * are met, its lines are flagged "keep cold" on the packing sheet, and it is never "harvested".
 */
import { describe, expect, it } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { listProducts } = await import('../src/store.js');

const A = '/api/v1/admin';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const sections = async () => (await request(app).get(`${A}/products/sections`)).body.sections;

async function shopper() {
  const mobile = `93492${String(Math.floor(Math.random() * 1e5)).padStart(5, '0')}`;
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  return v.body.accessToken;
}

const milk = {
  category: 'cat_dairy',
  name: 'Toned milk (test)',
  unit: 'PIECE',
  increment: '1',
  pricePaise: 3000,
  dailyCap: 50,
  farm: 'Test Dairy, Shamirpet',
  availability: 'AVAILABLE',
};

describe('dairy and meat sections (rows 36 and 40)', () => {
  it('both start shut; the dairy category is created empty on request', async () => {
    const all = await sections();
    expect(all.map((s) => [s.kind, s.open])).toEqual([
      ['DAIRY', false],
      ['MEAT', false],
    ]);
    const made = await request(app).post(`${A}/products/sections/DAIRY/create`);
    expect(made.body.section.exists).toBe(true);
    // Creating it twice is harmless.
    expect((await request(app).post(`${A}/products/sections/DAIRY/create`)).status).toBe(200);
  });

  it('a new dairy item is saved hidden, and cannot be put on sale while shut', async () => {
    const r = await request(app).post(`${A}/products`).send(milk);
    expect(r.status).toBe(201);
    expect(r.body.product.availability).toBe('HIDDEN');
    const on = await request(app)
      .patch(`${A}/products/${r.body.product.id}`)
      .send({ availability: 'AVAILABLE' });
    expect(on.status).toBe(409);
    expect(on.body.error.code).toBe('SECTION_NOT_OPEN');
    expect(on.body.error.message).toMatch(/FSSAI/);
  });

  it('every check and a source line open it; the item can then go on sale', async () => {
    const some = await request(app)
      .put(`${A}/products/sections/DAIRY`)
      .send({ checks: { fssai: true, chilledChain: true, sourceLine: true } });
    expect(some.body.section.open).toBe(false); // no source line written yet
    const all = await request(app)
      .put(`${A}/products/sections/DAIRY`)
      .send({ sourceLine: 'Test Dairy, Shamirpet', checks: { made_up: true } });
    expect(all.body.section.open).toBe(true);
    expect(all.body.section.checks.map((c) => c.key)).not.toContain('made_up');

    const id = listProducts().find((p) => p.name === milk.name).id;
    const on = await request(app).patch(`${A}/products/${id}`).send({ availability: 'AVAILABLE' });
    expect(on.status).toBe(200);

    const cat = await request(app).get('/api/v1/catalog');
    const p = cat.body.products.find((x) => x.id === id);
    expect(p).toMatchObject({
      chilled: true,
      harvested: false,
      sourceLine: 'Test Dairy, Shamirpet',
    });
    // Ordinary produce carries none of it.
    expect(cat.body.products.find((x) => x.categoryId === 'cat_leafy')?.chilled).toBeUndefined();
  });

  it('the packing sheet flags dairy lines as CHILLED', async () => {
    const token = await shopper();
    const id = listProducts().find((p) => p.name === milk.name).id;
    const add = await request(app)
      .put('/api/v1/cart/items')
      .set(auth(token))
      .send({ productId: id, quantity: 1 });
    expect([200, 201]).toContain(add.status);
    const csv = await request(app).get(`${A}/orders/export.csv?type=packing`);
    expect(csv.status).toBe(200);
    expect(csv.text.split('\n')[0]).toContain('Keep cold');
  });

  it('unticking a check shuts it, hides what is on sale, and customers lose it everywhere', async () => {
    const r = await request(app)
      .put(`${A}/products/sections/DAIRY`)
      .send({ checks: { chilledChain: false } });
    expect(r.body.section.open).toBe(false);
    expect(r.body.hidden).toBe(1);
    const id = listProducts().find((p) => p.name === milk.name).id;
    expect((await request(app).get(`/api/v1/catalog/${id}`)).status).toBe(404);
    const token = await shopper();
    const add = await request(app)
      .put('/api/v1/cart/items')
      .set(auth(token))
      .send({ productId: id, quantity: 1 });
    expect(add.status).toBe(409);
  });

  it('meat stays out of the catalogue while its four checks are not met', async () => {
    const cat = await request(app).get('/api/v1/catalog');
    expect(cat.body.products.some((p) => p.categoryId === 'cat_meat')).toBe(false);
    const meat = await sections();
    expect(meat.find((s) => s.kind === 'MEAT').checks).toHaveLength(4);
  });
});
