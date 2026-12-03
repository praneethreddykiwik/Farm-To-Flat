/**
 * The catalogue is built once every few seconds, not once per request. What matters: the answer is
 * byte-for-byte what it was before, a change shows once the few seconds pass, the phone is still
 * told not to store it, and the basket never prices from the kept copy.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const { app } = await import('../src/index.js');
const { clearCatalogCache } = await import('../src/routes/catalog.js');
const store = await import('../src/store.js');

const get = (q = '') => request(app).get(`/api/v1/catalog${q}`);

afterEach(() => {
  delete process.env.CATALOG_CACHE_MS;
  clearCatalogCache();
  vi.useRealTimers();
});

describe('catalogue short cache', () => {
  it('is off in tests by default: every request is built fresh', async () => {
    const a = await get();
    await new Promise((r) => setTimeout(r, 5));
    const b = await get();
    expect(a.status).toBe(200);
    expect(b.body.generatedAt).not.toBe(a.body.generatedAt);
  });

  it('serves the same build inside the window and a new one after it', async () => {
    process.env.CATALOG_CACHE_MS = '40';
    const a = await get();
    const b = await get();
    expect(b.text).toBe(a.text);
    await new Promise((r) => setTimeout(r, 60));
    const c = await get();
    expect(c.body.generatedAt).not.toBe(a.body.generatedAt);
    expect(c.body.products.length).toBe(a.body.products.length);
  });

  it('keeps a separate copy per filter', async () => {
    process.env.CATALOG_CACHE_MS = '1000';
    const all = await get();
    const veg = await get('?diet=VEG');
    const nonveg = await get('?diet=NONVEG');
    expect(veg.body.products.length + nonveg.body.products.length).toBe(all.body.products.length);
    expect(veg.text).not.toBe(all.text);
  });

  it('still tells the phone not to store it, and answers as JSON', async () => {
    process.env.CATALOG_CACHE_MS = '1000';
    const r = await get();
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['content-type']).toMatch(/application\/json/);
  });

  it('has the same shape as an uncached answer', async () => {
    const fresh = await get();
    process.env.CATALOG_CACHE_MS = '1000';
    clearCatalogCache();
    const cached = await get();
    expect(Object.keys(cached.body)).toEqual(Object.keys(fresh.body));
    expect(cached.body.products).toEqual(fresh.body.products);
    expect(cached.body.categories).toEqual(fresh.body.categories);
    void store;
  });
});
