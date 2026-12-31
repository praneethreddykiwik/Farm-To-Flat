/**
 * Order numbers come from a shared source so more than one API instance can't hand out the same
 * F2F-#### (slice 1 of the multi-server move). With a database the number is drawn from the
 * order_number_seq Postgres sequence via nextval(); without one (local / tests) it falls back to an
 * in-process counter, which is correct on a single server.
 *
 * These tests run with no database (NODE_ENV=test → persistEnabled false), so they exercise the
 * fallback and — crucially — the seam the real routes use: a number is reserved up-front with
 * nextOrderNumber() and passed into createOrder(), which must honour it rather than minting its own.
 * That pass-through is what makes the DB sequence the single source of truth in production.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createOrder, nextOrderNumber, listCommunities, listProducts } from '../src/store.js';

const numOf = (orderNumber) => {
  const m = /^F2F-(\d+)$/.exec(orderNumber);
  expect(m, `"${orderNumber}" should look like F2F-<n>`).toBeTruthy();
  return Number(m[1]);
};

let community;
let product;
beforeAll(() => {
  [community] = listCommunities();
  product = listProducts().find((p) => (p.availability || 'AVAILABLE') === 'AVAILABLE');
});

function place(orderNumber) {
  return createOrder({
    ...(orderNumber ? { orderNumber } : {}),
    communityId: community.id,
    block: community.blocks[0],
    flat: '1204',
    lines: [[product.id, 1]],
    customerName: 'Asha Rao',
    mobile: '9800000001',
    status: 'CONFIRMED',
    deliveryDate: '2026-11-14',
    window: 'MORNING',
  });
}

describe('order numbers — single source, collision-proof (slice 1)', () => {
  it('nextOrderNumber() yields unique, strictly increasing F2F-<n>', async () => {
    const got = [];
    for (let i = 0; i < 50; i += 1) got.push(await nextOrderNumber());
    const nums = got.map(numOf);
    // all distinct
    expect(new Set(got).size).toBe(got.length);
    // strictly increasing
    for (let i = 1; i < nums.length; i += 1) expect(nums[i]).toBeGreaterThan(nums[i - 1]);
  });

  it('createOrder honours a number reserved up-front (the route/sequence seam)', () => {
    const reserved = 'F2F-990001';
    const order = place(reserved);
    expect(order.orderNumber).toBe(reserved);
  });

  it('createOrder mints its own number when none is passed (seed / direct callers)', () => {
    const order = place();
    expect(order.orderNumber).toMatch(/^F2F-\d+$/);
  });

  it('two instances drawing numbers never collide, and createOrder keeps them distinct', async () => {
    // Simulate two servers each taking the next value, then each placing its order with it.
    const a = await nextOrderNumber();
    const b = await nextOrderNumber();
    expect(a).not.toBe(b);
    const oa = place(a);
    const ob = place(b);
    expect(oa.orderNumber).toBe(a);
    expect(ob.orderNumber).toBe(b);
    expect(oa.orderNumber).not.toBe(ob.orderNumber);
  });
});
