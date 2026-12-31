/**
 * Shared OTP limits (slice 7 of the single-server → multi-server move, the hybrid).
 *
 * Three per-mobile guards that used to live in one process's memory — and so loosened N-fold behind
 * a load balancer — now hold across instances:
 *   1. the per-number login-code REQUEST rate (the `otpPerMobile` limiter, `shared: true`);
 *   2. the per-code wrong-guess count (carried on the shared OtpChallenge row, read back on a
 *      cross-instance verify);
 *   3. the hourly wrong-guess lockout (seeded on a cross-instance verify from its shared bucket).
 * The per-IP flood limiters stay in memory by design — a cheap first line that must not add a DB
 * write to every anonymous request.
 *
 * The persistence seams (takeRateBucket / getOtpChallenge / peekRateBucket) are mocked to stand in
 * for the database; the in-process fallback (persistEnabled false) is covered by the OTP suites.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_OTP = '1';

const { takeRateBucket, getOtpChallenge, peekRateBucket } = vi.hoisted(() => ({
  takeRateBucket: vi.fn(),
  getOtpChallenge: vi.fn(),
  peekRateBucket: vi.fn(),
}));
vi.mock('../src/persistence.js', async (orig) => ({
  ...(await orig()),
  takeRateBucket,
  getOtpChallenge,
  peekRateBucket,
}));

const hashOtp = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');
const run = (mw, req) =>
  new Promise((resolve) => mw(req, { setHeader: () => {} }, (err) => resolve(err)));

describe('shared per-mobile OTP request rate (slice 7)', () => {
  let rateLimit, resetRateLimits;
  beforeEach(async () => {
    vi.resetModules();
    takeRateBucket.mockReset();
    ({ rateLimit, resetRateLimits } = await import('../src/lib/rate-limit.js'));
    resetRateLimits();
  });
  afterEach(() => vi.restoreAllMocks());

  const mw = () =>
    rateLimit({ windowMs: 60_000, max: 5, key: (r) => r.body.mobile, enabled: true, shared: true });

  it('allows while the SHARED count is within the ceiling, refuses once it is over', async () => {
    takeRateBucket.mockResolvedValueOnce({ count: 5, resetAt: Date.now() + 60_000 });
    expect(await run(mw(), { body: { mobile: '9000000001' } })).toBeUndefined();
    takeRateBucket.mockResolvedValueOnce({ count: 6, resetAt: Date.now() + 60_000 });
    const err = await run(mw(), { body: { mobile: '9000000001' } });
    expect(err?.status).toBe(429);
    expect(err?.code).toBe('RATE_LIMITED');
  });

  it('counts across instances: a second instance sees the first instance\u2019s hits', async () => {
    // The shared store, not this process, is the source of truth — so the same key is over the
    // ceiling here even though THIS instance never served it before.
    takeRateBucket.mockResolvedValue({ count: 7, resetAt: Date.now() + 60_000 });
    expect((await run(mw(), { body: { mobile: '9000000002' } }))?.status).toBe(429);
  });

  it('falls back to the in-memory window when there is no database', async () => {
    takeRateBucket.mockResolvedValue(null);
    const limiter = mw();
    for (let i = 0; i < 5; i++)
      expect(await run(limiter, { body: { mobile: '9000000003' } })).toBeUndefined();
    expect((await run(limiter, { body: { mobile: '9000000003' } }))?.status).toBe(429);
  });
});

describe('shared per-code attempt count + hourly lockout (slice 7)', () => {
  beforeEach(() => {
    getOtpChallenge.mockReset();
    peekRateBucket.mockReset();
    peekRateBucket.mockResolvedValue(0);
  });
  afterEach(() => vi.restoreAllMocks());

  async function freshStore() {
    vi.resetModules();
    return import('../src/customer-store.js');
  }

  it('honours the attempt count a verify on another instance already spent', async () => {
    // Two wrong guesses already landed elsewhere; this instance has never seen the number.
    getOtpChallenge.mockResolvedValue({
      codeHash: hashOtp('654321'),
      expiresAt: Date.now() + 5 * 60 * 1000,
      attempts: 2,
    });
    const cs = await freshStore();
    const r = await cs.verifyOtp('9990000001', '000000'); // wrong → 3rd strike → locked
    expect(r.error?.code).toBe('OTP_LOCKED');
  });

  it('locks out when the shared hourly fail bucket is already at the ceiling', async () => {
    getOtpChallenge.mockResolvedValue({
      codeHash: hashOtp('654321'),
      expiresAt: Date.now() + 5 * 60 * 1000,
      attempts: 0,
    });
    peekRateBucket.mockResolvedValue(10); // 10 wrong guesses this hour, across instances
    const cs = await freshStore();
    const r = await cs.verifyOtp('9990000002', '654321'); // even the RIGHT code is refused
    expect(r.error?.code).toBe('OTP_LOCKED');
  });
});
