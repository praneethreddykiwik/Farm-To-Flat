import { describe, expect, it, vi, afterEach } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://proj.supabase.co';
const { app } = await import('../src/index.js');

/**
 * The image proxy must never become an open proxy. The only caller input is the object key, and it
 * is validated against a strict filename pattern before any upstream fetch is built. These assert
 * that hostile keys are refused BEFORE a network call — we check the status is a client rejection
 * (400/404), never a 200 or a 5xx that would imply we tried to fetch an attacker-chosen target.
 */
describe('image proxy key validation (SSRF guard)', () => {
  const bad = [
    '..%2f..%2fetc%2fpasswd',
    'x.png%2f..%2fy',
    'not-an-image.txt',
    'noextension',
    'has space.png',
    'semi;colon.png',
  ];
  for (const key of bad) {
    it(`refuses a hostile key: ${key}`, async () => {
      const r = await request(app).get(`/api/v1/img/${key}?w=480`);
      expect([400, 404]).toContain(r.status);
      expect(r.status).not.toBe(200);
    });
  }

  it('accepts only the known image extensions in the pattern', async () => {
    // A well-formed key passes validation (the upstream fetch may then fail in a test env with no
    // real Supabase, but it must get PAST the 400 guard — i.e. not be rejected as malformed).
    const r = await request(app).get('/api/v1/img/1700000000000-abc123.png?w=240');
    expect(r.status).not.toBe(400);
  });

  it('is reachable without authentication (product images are public)', async () => {
    const r = await request(app).get('/api/v1/img/anything.png');
    expect(r.status).not.toBe(401);
    expect(r.status).not.toBe(403);
  });
});

/**
 * These images are embedded cross-origin (the admin console on fooducia.in and the marketing site
 * load them from api.fooducia.in via <img>). The app's global Cross-Origin-Resource-Policy is
 * same-origin, which a browser enforces on an embed and which silently broke every admin thumbnail.
 * The proxy must override it to cross-origin on a served image.
 */
describe('image proxy embedding headers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('serves a public image as cross-origin so a browser can embed it from another origin', async () => {
    const png = Buffer.from('fake-webp-bytes');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        headers: { get: () => 'image/webp' },
        arrayBuffer: async () => png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength),
      })),
    );
    const r = await request(app).get('/api/v1/img/1700000000000-abc123.png?w=240');
    expect(r.status).toBe(200);
    expect(r.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(r.headers['cache-control']).toContain('immutable');
    expect(r.headers['content-type']).toContain('image/webp');
  });
});

/**
 * Product photos looked blurry because the product page was served a 480/960 px image at quality 70
 * and stretched it. The proxy now offers the 1536 px upload size and a higher quality for big images.
 */
describe('image proxy sizes and quality', () => {
  afterEach(() => vi.unstubAllGlobals());

  const capture = () => {
    const calls = [];
    const bytes = Buffer.from('fake-webp-bytes');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) => {
        calls.push(String(url));
        return {
          ok: true,
          headers: { get: () => 'image/webp' },
          arrayBuffer: async () =>
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        };
      }),
    );
    return calls;
  };

  it('serves the full 1536 px size at a higher quality for the product page', async () => {
    const calls = capture();
    const r = await request(app).get('/api/v1/img/1700000000000-abc123.png?w=1536');
    expect(r.status).toBe(200);
    expect(calls[0]).toContain('width=1536');
    expect(calls[0]).toContain('quality=82');
  });

  it('keeps small thumbnails light', async () => {
    const calls = capture();
    await request(app).get('/api/v1/img/1700000000000-abc123.png?w=240');
    expect(calls[0]).toContain('width=240');
    expect(calls[0]).toContain('quality=70');
  });

  it('falls back to 480 for a width off the ladder (no arbitrary sizes)', async () => {
    const calls = capture();
    await request(app).get('/api/v1/img/1700000000000-abc123.png?w=5000');
    expect(calls[0]).toContain('width=480');
  });
});
