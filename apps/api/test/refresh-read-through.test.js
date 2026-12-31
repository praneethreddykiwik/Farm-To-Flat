/**
 * Multi-instance refresh (slice 2 of the single-server → multi-server move).
 *
 * Refresh tokens are already written to and hydrated from the shared Session table, but rotation used
 * to look a token up in THIS process's in-memory map only. So a refresh request that the load
 * balancer sent to an instance which hadn't minted the token (or that booted before it existed)
 * found nothing and signed the customer out — the "randomly logged out" bug. rotateRefresh now reads
 * through to the shared store on a miss.
 *
 * getSession (the read-through) is mocked here to stand in for the database; the in-process fallback
 * (persistEnabled false in tests) otherwise behaves exactly as before, which the existing
 * minor-security-31 suite still covers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';

const { getSession } = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('../src/persistence.js', async (orig) => ({ ...(await orig()), getSession }));

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

async function freshStore() {
  vi.resetModules();
  return import('../src/customer-store.js');
}

describe('refresh token read-through (multi-instance)', () => {
  beforeEach(() => getSession.mockReset());
  afterEach(() => vi.restoreAllMocks());

  it('honours a token this instance never issued but the shared store holds', async () => {
    const cs = await freshStore();
    getSession.mockResolvedValue({ customerId: 'cus_remote', expiresAt: Date.now() + 1e9 });
    const raw = 'ref_minted_on_another_server';

    const rotated = await cs.rotateRefresh(raw);

    expect(rotated).toMatchObject({ customerId: 'cus_remote' });
    expect(rotated.accessToken).toMatch(/^acc_/);
    expect(rotated.refreshToken).toMatch(/^ref_/);
    // it looked the token up by its hash, never the raw value
    expect(getSession).toHaveBeenCalledWith(hash(raw));
    // and the freshly minted access token now resolves on this instance
    expect(cs.resolveAccess(rotated.accessToken)).toBe('cus_remote');
  });

  it('refuses a token absent from both memory and the shared store', async () => {
    const cs = await freshStore();
    getSession.mockResolvedValue(null);
    expect(await cs.rotateRefresh('ref_nowhere')).toBeNull();
  });

  it('refuses an expired token even if the shared store still has the row', async () => {
    const cs = await freshStore();
    getSession.mockResolvedValue({ customerId: 'cus_exp', expiresAt: Date.now() - 1000 });
    expect(await cs.rotateRefresh('ref_expired')).toBeNull();
  });

  it('does not read through when the token is already in this instance', async () => {
    const cs = await freshStore();
    const live = cs.issueTokens('cus_local');
    const rotated = await cs.rotateRefresh(live.refreshToken);
    expect(rotated).toMatchObject({ customerId: 'cus_local' });
    expect(getSession).not.toHaveBeenCalled();
  });
});
