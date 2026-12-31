/**
 * Multi-instance basket read-through (slice 5 of the single-server → multi-server move).
 *
 * Baskets already persist (cartSave) and hydrate at boot, but an instance that booted before this
 * customer last changed their basket (on another server) holds only an empty copy and shows an empty
 * basket. ensureCartLoaded adopts the stored basket on a miss — but only when the local copy is
 * empty/absent AND the store has items, so it never clobbers a fresher, not-yet-flushed local change.
 *
 * getCart is mocked here; the no-database fallback is what the HTTP cart tests exercise.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';

const { getCart } = vi.hoisted(() => ({ getCart: vi.fn() }));
vi.mock('../src/persistence.js', async (orig) => ({ ...(await orig()), getCart }));

async function freshStore() {
  vi.resetModules();
  return import('../src/customer-store.js');
}

describe('basket read-through (multi-instance)', () => {
  beforeEach(() => getCart.mockReset());
  afterEach(() => vi.restoreAllMocks());

  it('adopts a saved basket from the shared store when memory is empty', async () => {
    const store = await freshStore();
    getCart.mockResolvedValue({
      items: [{ id: 'ci_1', productId: 'p1', quantity: 2, note: null }],
      couponCode: 'SAVE10',
    });
    await store.ensureCartLoaded('cus_a');
    const c = store.rawCart('cus_a');
    expect(c.items).toHaveLength(1);
    expect(c.items[0].productId).toBe('p1');
    expect(c.couponCode).toBe('SAVE10');
    expect(getCart).toHaveBeenCalledWith('cus_a');
  });

  it('keeps a non-empty local basket and never reads the store (no clobber of fresh local)', async () => {
    const store = await freshStore();
    store
      .rawCart('cus_b')
      .items.push({ id: 'local_1', productId: 'local', quantity: 1, note: null });
    getCart.mockResolvedValue({
      items: [{ id: 'db_1', productId: 'stale', quantity: 9, note: null }],
      couponCode: null,
    });
    await store.ensureCartLoaded('cus_b');
    expect(getCart).not.toHaveBeenCalled();
    expect(store.rawCart('cus_b').items[0].productId).toBe('local');
  });

  it('stays empty when neither memory nor the store has a basket', async () => {
    const store = await freshStore();
    getCart.mockResolvedValue(null);
    await store.ensureCartLoaded('cus_c');
    expect(store.rawCart('cus_c').items).toHaveLength(0);
  });

  it('does not adopt an empty stored basket (nothing to show)', async () => {
    const store = await freshStore();
    getCart.mockResolvedValue({ items: [], couponCode: 'X' });
    await store.ensureCartLoaded('cus_d');
    const c = store.rawCart('cus_d');
    expect(c.items).toHaveLength(0);
    expect(c.couponCode).toBeNull();
  });
});
