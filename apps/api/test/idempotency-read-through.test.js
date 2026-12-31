/**
 * Multi-instance idempotency (slice 4 of the single-server → multi-server move).
 *
 * The reservation and the remembered response used to live only in the handling instance's memory.
 * Behind a load balancer a double-tap or a retry can hit a different server: the reservation missed,
 * so both copies processed (a double order / double charge), and a retry could not replay the first
 * response. idempotencyBegin now reserves atomically in the shared store, and idempotencyGet reads a
 * completed response through to it.
 *
 * The persistence seams (reserveIdempotency / getIdempotency / persist.idempotency*) are mocked here;
 * the in-process fallback (no database in tests) is what the HTTP-level idempotency.test.js exercises.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';

const { reserveIdempotency, getIdempotency, idempotencyComplete, idempotencyDelete } = vi.hoisted(
  () => ({
    reserveIdempotency: vi.fn(),
    getIdempotency: vi.fn(),
    idempotencyComplete: vi.fn(),
    idempotencyDelete: vi.fn(),
  }),
);

vi.mock('../src/persistence.js', async (orig) => {
  const actual = await orig();
  return {
    ...actual,
    reserveIdempotency,
    getIdempotency,
    persist: { ...actual.persist, idempotencyComplete, idempotencyDelete },
  };
});

async function fresh() {
  vi.resetModules();
  return import('../src/lib/idempotency.js');
}

describe('idempotency — shared reservation + replay (multi-instance)', () => {
  beforeEach(() => {
    reserveIdempotency.mockReset();
    getIdempotency.mockReset();
    idempotencyComplete.mockReset();
    idempotencyDelete.mockReset();
  });
  afterEach(() => vi.restoreAllMocks());

  it('a key reserved in the shared store lets this request proceed', async () => {
    const idem = await fresh();
    reserveIdempotency.mockResolvedValue('reserved');
    expect(await idem.idempotencyBegin('cus_a', 'k1')).toBe(true);
    expect(reserveIdempotency).toHaveBeenCalledWith('cus_a', 'k1');
  });

  it('a key another instance is handling right now is refused (concurrent double-submit)', async () => {
    const idem = await fresh();
    reserveIdempotency.mockResolvedValue('in_flight');
    expect(await idem.idempotencyBegin('cus_a', 'k2')).toBe(false);
  });

  it('a key already completed elsewhere is refused (the caller replays instead)', async () => {
    const idem = await fresh();
    reserveIdempotency.mockResolvedValue('done');
    expect(await idem.idempotencyBegin('cus_a', 'k3')).toBe(false);
  });

  it('with no database it falls back to the in-memory reservation (single server)', async () => {
    const idem = await fresh();
    reserveIdempotency.mockResolvedValue('no_db');
    expect(await idem.idempotencyBegin('cus_a', 'k4')).toBe(true);
    expect(await idem.idempotencyBegin('cus_a', 'k4')).toBe(false); // same instance, still guarded
  });

  it('a transient store error still guards a same-instance duplicate', async () => {
    const idem = await fresh();
    reserveIdempotency.mockResolvedValue('error');
    expect(await idem.idempotencyBegin('cus_a', 'k5')).toBe(true);
    expect(await idem.idempotencyBegin('cus_a', 'k5')).toBe(false);
  });

  it('replays a response the shared store remembers (retry landing on another instance)', async () => {
    const idem = await fresh();
    getIdempotency.mockResolvedValue({ status: 201, body: { order: { id: 'ord_1' } } });
    const r = await idem.idempotencyGet('cus_b', 'k6');
    expect(r).toMatchObject({ status: 201, body: { order: { id: 'ord_1' } } });
    expect(getIdempotency).toHaveBeenCalledWith('cus_b', 'k6');
  });

  it('a locally cached response wins without reading the store', async () => {
    const idem = await fresh();
    idem.idempotencyPut('cus_c', 'k7', 201, { ok: true });
    expect(idempotencyComplete).toHaveBeenCalledWith('cus_c', 'k7', 201, { ok: true });
    getIdempotency.mockResolvedValue(null);
    const r = await idem.idempotencyGet('cus_c', 'k7');
    expect(r).toMatchObject({ status: 201, body: { ok: true } });
    expect(getIdempotency).not.toHaveBeenCalled();
  });

  it('abort releases the key in the shared store so a genuine retry can run', async () => {
    const idem = await fresh();
    idem.idempotencyAbort('cus_d', 'k8');
    expect(idempotencyDelete).toHaveBeenCalledWith('cus_d', 'k8');
  });
});
