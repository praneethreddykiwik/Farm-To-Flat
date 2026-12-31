import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseOtpAllowlist } from '../src/lib/validators.js';

/**
 * App Review rejected iOS 0.2.0 (7) on 18 Dec 2026 (Guideline 2.1): the reviewer could not sign in
 * with the number and fixed code given to them. The allowlist was compared exactly as typed in the
 * Render dashboard, so a "+91 …", spaced or 0-prefixed entry never matched the 10-digit number the
 * app sends. Entries are now read with the same rule as the sign-in form.
 */
const REVIEWER = '9876500077';

describe('parseOtpAllowlist', () => {
  it('reads every common way of writing the same number', () => {
    for (const raw of [
      '9876500077',
      ' 9876500077 ',
      '+91 98765 00077',
      '+919876500077',
      '919876500077',
      '09876500077',
      '98765-00077',
    ]) {
      expect([...parseOtpAllowlist(raw).numbers], raw).toEqual([REVIEWER]);
    }
  });

  it('splits on commas, semicolons and new lines and drops blanks', () => {
    const r = parseOtpAllowlist('9876500077, +91 9000012345;\n,, 8000012345');
    expect([...r.numbers].sort()).toEqual(['8000012345', '9000012345', '9876500077']);
    expect(r.invalid).toBe(0);
  });

  it('counts entries that are not a mobile instead of keeping them', () => {
    const r = parseOtpAllowlist('9876500077,12345,abc,1111111111');
    expect([...r.numbers]).toEqual([REVIEWER]);
    expect(r.invalid).toBe(3);
  });

  it('is empty for an unset variable', () => {
    expect(parseOtpAllowlist(undefined)).toEqual({ numbers: new Set(), invalid: 0 });
  });
});

describe('production sign-in for a reviewer number written with +91 and spaces', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_DEV_OTP = '1';
    process.env.DEV_OTP_ALLOWLIST = '+91 98765 00077, not-a-number';
  });
  afterEach(() => {
    vi.resetModules();
    delete process.env.ALLOW_DEV_OTP;
    delete process.env.DEV_OTP_ALLOWLIST;
    process.env.NODE_ENV = 'test';
  });

  it('accepts the fixed code, and still never returns it in the response', async () => {
    const store = await import('../src/customer-store.js');
    const r = await store.requestOtp(REVIEWER);
    expect(r.ok).toBe(true);
    expect(r).not.toHaveProperty('devOtp');
    const v = await store.verifyOtp(REVIEWER, '123456');
    expect(v.error).toBeUndefined();
    expect(v.ok).toBe(true);
  });

  it('a number not on the list is still refused the fixed code', async () => {
    const store = await import('../src/customer-store.js');
    const r = await store.requestOtp('9000012345');
    expect(r.ok).not.toBe(true); // no channel in tests: it must not quietly accept 123456
    const v = await store.verifyOtp('9000012345', '123456');
    expect(v.ok).not.toBe(true);
  });

  it('tells the operator panel about the entry it ignored', async () => {
    const store = await import('../src/customer-store.js');
    const s = store.otpStatus();
    expect(s.devCode.allowlistSize).toBe(1);
    expect(s.devCode.allowlistInvalid).toBe(1);
    expect(s.blockers.join(' ')).toMatch(/not a valid 10-digit mobile/);
  });
});
