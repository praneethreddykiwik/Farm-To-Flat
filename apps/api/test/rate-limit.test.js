/**
 * The limiter is the only thing between the OTP flow and an account-takeover grind: verifyOtp
 * allows three guesses, but a fresh request resets that counter, so the request side has to be
 * capped. These exercise the middleware directly with `enabled: true`, since it is deliberately
 * inert under NODE_ENV=test.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { ipOf, largeBodyLimit, rateLimit, resetRateLimits } from '../src/lib/rate-limit.js';

const run = (mw, req) =>
  new Promise((resolve) => {
    const res = { setHeader: () => {} };
    mw(req, res, (err) => resolve(err));
  });

describe('rateLimit', () => {
  beforeEach(() => resetRateLimits());

  it('allows up to max, then refuses with 429 and a retry hint', async () => {
    const mw = rateLimit({ windowMs: 60_000, max: 3, key: () => 'k', enabled: true });
    for (let i = 0; i < 3; i++) expect(await run(mw, {})).toBeUndefined();

    const err = await run(mw, {});
    expect(err?.status).toBe(429);
    expect(err?.code).toBe('RATE_LIMITED');
    expect(Number(err?.details?.retryAfterSeconds)).toBeGreaterThan(0);
  });

  it('counts each key separately, so one attacker cannot lock out everyone', async () => {
    const mw = rateLimit({
      windowMs: 60_000,
      max: 1,
      key: (req) => req.body.mobile,
      enabled: true,
    });
    expect(await run(mw, { body: { mobile: '9000000001' } })).toBeUndefined();
    expect((await run(mw, { body: { mobile: '9000000001' } }))?.status).toBe(429);
    // a different number is untouched
    expect(await run(mw, { body: { mobile: '9000000002' } })).toBeUndefined();
  });

  it('lets the window expire', async () => {
    const mw = rateLimit({ windowMs: 15, max: 1, key: () => 'k', enabled: true });
    expect(await run(mw, {})).toBeUndefined();
    expect((await run(mw, {}))?.status).toBe(429);
    await new Promise((r) => setTimeout(r, 25));
    expect(await run(mw, {})).toBeUndefined();
  });

  it('never blocks a request whose key cannot be computed', async () => {
    const mw = rateLimit({
      windowMs: 60_000,
      max: 0,
      key: (req) => req.body.mobile, // throws: no body
      enabled: true,
    });
    expect(await run(mw, {})).toBeUndefined();
  });

  it('ipOf falls back when express gives no ip', () => {
    expect(ipOf({ ip: '1.2.3.4' })).toBe('1.2.3.4');
    expect(ipOf({ socket: { remoteAddress: '5.6.7.8' } })).toBe('5.6.7.8');
    expect(ipOf({})).toBe('unknown');
  });
});

describe('largeBodyLimit', () => {
  beforeEach(() => resetRateLimits());

  it('caps one customer across the large-body routes and leaves others alone', async () => {
    const mw = largeBodyLimit({ max: 2, enabled: true });
    expect(await run(mw, { customerId: 'cus_a' })).toBeUndefined();
    expect(await run(mw, { customerId: 'cus_a' })).toBeUndefined();
    const err = await run(mw, { customerId: 'cus_a' });
    expect(err?.status).toBe(429);
    expect(await run(mw, { customerId: 'cus_b' })).toBeUndefined();
  });

  it('counts uploads only: reading a photo route never uses up the allowance', async () => {
    const mw = largeBodyLimit({ max: 1, enabled: true });
    for (let i = 0; i < 5; i++)
      expect(await run(mw, { customerId: 'cus_a', method: 'GET' })).toBeUndefined();
    expect(await run(mw, { customerId: 'cus_a', method: 'POST' })).toBeUndefined();
    expect((await run(mw, { customerId: 'cus_a', method: 'POST' }))?.status).toBe(429);
  });

  it('is mounted before the body parser on every 8 MB customer route, not on the meal plan', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const lines = src.split('\n').filter((l) => /requireAuth,.*json8mb\)/.test(l));
    expect(lines.length).toBe(4);
    for (const l of lines) expect(l).toMatch(/requireAuth, bigBody, json8mb/);
    expect(src).toMatch(/meals\/plan`, requireAuth, json1mb\)/);
  });
});
