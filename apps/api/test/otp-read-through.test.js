/**
 * Multi-instance login OTP (slice 3 of the single-server → multi-server move).
 *
 * requestOtp stores the code in one instance's memory; verify used to read that same memory, so a
 * code requested on instance A and verified on instance B (the two requests can hit different
 * servers behind a load balancer) failed as "expired" even though it was right — a false logout at
 * the sign-in gate. verifyOtp / checkOtpOnly now pre-warm from the shared OtpChallenge table.
 *
 * getOtpChallenge (the read-through) is mocked here to stand in for the database; only the code hash
 * is ever stored. The in-process path (persistEnabled false in tests) is unchanged and still covered
 * by the existing OTP suites.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.ALLOW_DEV_OTP = '1';

const { getOtpChallenge } = vi.hoisted(() => ({ getOtpChallenge: vi.fn() }));
vi.mock('../src/persistence.js', async (orig) => ({ ...(await orig()), getOtpChallenge }));

const hashOtp = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');
const challenge = (code, msFromNow) => ({
  codeHash: hashOtp(code),
  expiresAt: Date.now() + msFromNow,
});

async function freshStore() {
  vi.resetModules();
  return import('../src/customer-store.js');
}

describe('login OTP read-through (multi-instance)', () => {
  beforeEach(() => getOtpChallenge.mockReset());
  afterEach(() => vi.restoreAllMocks());

  it('verifies a code requested on another instance (request-on-A / verify-on-B)', async () => {
    const cs = await freshStore();
    getOtpChallenge.mockResolvedValue(challenge('654321', 5 * 60 * 1000));

    const v = await cs.verifyOtp('9810000001', '654321');

    expect(v.error).toBeUndefined();
    expect(v.ok).toBe(true);
    expect(v.customer).toBeTruthy();
    expect(getOtpChallenge).toHaveBeenCalledWith('9810000001');
  });

  it('rejects a wrong code even when the shared store holds the challenge', async () => {
    const cs = await freshStore();
    getOtpChallenge.mockResolvedValue(challenge('654321', 5 * 60 * 1000));
    const v = await cs.verifyOtp('9810000002', '000000');
    expect(v.error?.code).toBe('OTP_INVALID');
    expect(v.ok).not.toBe(true);
  });

  it('rejects an expired challenge from the shared store', async () => {
    const cs = await freshStore();
    getOtpChallenge.mockResolvedValue(challenge('654321', -1000));
    const v = await cs.verifyOtp('9810000003', '654321');
    expect(v.error?.code).toBe('OTP_INVALID');
  });

  it('rejects when the shared store has nothing either', async () => {
    const cs = await freshStore();
    getOtpChallenge.mockResolvedValue(null);
    const v = await cs.verifyOtp('9810000004', '654321');
    expect(v.error?.code).toBe('OTP_INVALID');
  });

  it('does not read through when this instance already holds the code', async () => {
    const cs = await freshStore();
    const mobile = '9810000005';
    const req = await cs.requestOtp(mobile); // dev code (123456) minted locally in test env
    expect(req.ok).toBe(true);
    const v = await cs.verifyOtp(mobile, '123456');
    expect(v.ok).toBe(true);
    expect(getOtpChallenge).not.toHaveBeenCalled();
  });
});
