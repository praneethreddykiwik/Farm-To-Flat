/**
 * The photo-search client (lib/lens-client.js): run Drishti on its own server when LENS_SERVICE_URL
 * is set, in-process otherwise, and fall back to in-process when the service can't be reached — so
 * splitting the model onto its own box can never make photo search worse. The model itself is mocked;
 * this is about which path runs, not about the maths.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FULL = { ranked: [{ key: 'tomato', productId: 'p1', p: 0.9 }], gate: { from: 'local' } };
const LOCAL_CENTRE = { ranked: [{ key: 'local-centre' }], gate: { from: 'local' } };

vi.mock('../src/lib/lens-model.js', () => ({
  classify: vi.fn(async () => FULL),
  averageLooks: vi.fn((first, second) => ({ ranked: ['avg'], first, second, gate: first.gate })),
  withCentreLook: vi.fn(async () => LOCAL_CENTRE),
}));

const { classifyPhoto, secondLook, lensServiceUrl, pingLensService, _resetLensClientWarn } =
  await import('../src/lib/lens-client.js');
const lensModel = await import('../src/lib/lens-model.js');

const REMOTE = { LENS_SERVICE_URL: 'http://lens.test', LENS_SERVICE_TOKEN: 'tok' };
const buf = Buffer.from('image-bytes');

function fetchReturns({ status = 200, ok = status < 400, body = {} } = {}) {
  global.fetch = vi.fn(async () => ({ status, ok, json: async () => body }));
}

beforeEach(() => {
  _resetLensClientWarn();
  lensModel.classify.mockClear();
  lensModel.withCentreLook.mockClear();
  lensModel.averageLooks.mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  delete global.fetch;
});

describe('lensServiceUrl', () => {
  it('is empty without the env var and strips a trailing slash', () => {
    expect(lensServiceUrl({})).toBe('');
    expect(lensServiceUrl({ LENS_SERVICE_URL: 'http://lens.test/' })).toBe('http://lens.test');
  });
});

describe('classifyPhoto', () => {
  it('runs in-process when no service is configured', async () => {
    const r = await classifyPhoto(buf, {});
    expect(r).toBe(FULL);
    expect(lensModel.classify).toHaveBeenCalledOnce();
    expect(global.fetch).toBeUndefined();
  });

  it('calls the service (with the token) when configured and does not run the model locally', async () => {
    const remote = { ranked: [{ key: 'onion', productId: 'p2', p: 0.8 }], gate: { from: 'remote' } };
    fetchReturns({ body: remote });
    const r = await classifyPhoto(buf, REMOTE);
    expect(r).toEqual(remote);
    expect(lensModel.classify).not.toHaveBeenCalled();
    const [url, opts] = global.fetch.mock.calls[0];
    expect(url).toBe('http://lens.test/classify?look=full');
    expect(opts.method).toBe('POST');
    expect(opts.headers['x-lens-token']).toBe('tok');
  });

  it('returns null on a 503 (busy / unavailable) without falling back to the local model', async () => {
    fetchReturns({ status: 503 });
    const r = await classifyPhoto(buf, REMOTE);
    expect(r).toBeNull();
    expect(lensModel.classify).not.toHaveBeenCalled();
  });

  it('falls back to the in-process model when the service cannot be reached', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const r = await classifyPhoto(buf, REMOTE);
    expect(r).toBe(FULL);
    expect(lensModel.classify).toHaveBeenCalledOnce();
  });

  it('falls back to the in-process model on a non-503 error status (e.g. bad token)', async () => {
    fetchReturns({ status: 401 });
    const r = await classifyPhoto(buf, REMOTE);
    expect(r).toBe(FULL);
    expect(lensModel.classify).toHaveBeenCalledOnce();
  });
});

describe('pingLensService', () => {
  it('reports not-configured when no service URL is set', async () => {
    expect(await pingLensService({})).toEqual({ configured: false });
    expect(global.fetch).toBeUndefined();
  });

  it('reports reachable + model state when the service answers', async () => {
    fetchReturns({ status: 200, body: { ok: true, model: { state: 'ready' } } });
    const r = await pingLensService(REMOTE);
    expect(r).toMatchObject({ configured: true, reachable: true, status: 200, model: 'ready' });
    expect(typeof r.ms).toBe('number');
    expect(global.fetch.mock.calls[0][0]).toBe('http://lens.test/health');
  });

  it('reports unreachable (never throws) when the service is down', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const r = await pingLensService(REMOTE);
    expect(r).toMatchObject({ configured: true, reachable: false });
    expect(r.error).toContain('ECONNREFUSED');
  });
});

describe('secondLook', () => {
  const first = { ranked: [{ key: 'tomato', productId: 'p1', p: 0.5 }], gate: { from: 'local' } };

  it('keeps the first look when there is nothing to average', async () => {
    expect(await secondLook(buf, { ranked: [] }, REMOTE)).toEqual({ ranked: [] });
  });

  it('runs the in-process second look when no service is configured', async () => {
    const r = await secondLook(buf, first, {});
    expect(r).toBe(LOCAL_CENTRE);
    expect(lensModel.withCentreLook).toHaveBeenCalledOnce();
  });

  it('averages the service centre look into the first when configured', async () => {
    const centre = { ranked: [{ key: 'tomato', p: 0.6 }], gate: { from: 'remote' } };
    fetchReturns({ body: centre });
    const r = await secondLook(buf, first, REMOTE);
    expect(lensModel.averageLooks).toHaveBeenCalledWith(first, centre);
    expect(r.first).toBe(first);
    expect(lensModel.withCentreLook).not.toHaveBeenCalled();
  });

  it('keeps the first look when the service is busy (503)', async () => {
    fetchReturns({ status: 503 });
    const r = await secondLook(buf, first, REMOTE);
    expect(r).toBe(first);
    expect(lensModel.averageLooks).not.toHaveBeenCalled();
  });

  it('falls back to the in-process second look when the service is unreachable', async () => {
    global.fetch = vi.fn(async () => {
      throw new Error('ETIMEDOUT');
    });
    const r = await secondLook(buf, first, REMOTE);
    expect(r).toBe(LOCAL_CENTRE);
    expect(lensModel.withCentreLook).toHaveBeenCalledOnce();
  });
});
