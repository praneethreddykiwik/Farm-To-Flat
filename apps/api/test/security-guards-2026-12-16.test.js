import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Guards for the 16 Dec 2026 security audit fixes, so they cannot silently regress.
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

describe('photo model is bounded (audit 16 Dec)', () => {
  const s = read('src/lib/lens-model.js');
  it('caps the image decode so a decompression bomb cannot OOM the instance', () => {
    // both sharp() calls (preprocess + withCentreLook) must set a pixel cap
    expect((s.match(/limitInputPixels: 50_000_000/g) || []).length).toBeGreaterThanOrEqual(2);
  });
  it('gates inference concurrency so photos cannot starve orders', () => {
    expect(s).toMatch(/class LensBusyError/);
    expect(s).toMatch(/underLens\(async \(\) => probabilities/);
  });
});

describe('hot paths do not clone whole tables (audit 16 Dec)', () => {
  it('POST /events counts without cloning the event table', () => {
    const r = read('src/routes/events.js');
    expect(r).toMatch(/countEventsSince/);
    expect(r).not.toMatch(/listEvents\(\{ fromMs: since \}\)\.filter/);
    expect(read('src/ops-store.js')).toMatch(/export function countOps/);
  });
});

describe('input hardening (audit 16 Dec)', () => {
  it('catalog search query is length-bounded', () => {
    expect(read('src/routes/catalog.js')).toMatch(/q: z\.string\(\)\.max\(100\)/);
  });
  it('procurement download filename does not use the raw date query param', () => {
    const r = read('src/routes/admin/procurement.js');
    expect(r).not.toMatch(/filename="f2f-procurement-\$\{lang\}-\$\{req\.query\.date/);
  });
});

describe('report household key never falls back to a committed literal in prod (DPDP)', () => {
  it('uses a random key + warns when the secret is unset, not a hard-coded string', () => {
    const r = read('src/lib/report.js');
    expect(r).not.toMatch(/IS_PROD \? 'f2f-report-unset-secret'/);
    expect(r).toMatch(/randomBytes\(32\)/);
  });
});

describe('webhook has its own rate limit (audit 16 Dec)', () => {
  it('the Razorpay webhook is mounted behind a per-IP limiter', () => {
    const idx = read('src/index.js');
    expect(idx).toMatch(/`\$\{v1\}\/webhooks`,\s*\n?\s*rateLimit\(/);
  });
});
