/**
 * The standalone lens service (src/lens-server.js): auth, input guards, and that it returns the
 * model's ranking for the full and centre looks. The model is mocked — this tests the HTTP shell
 * that lets Drishti run on its own server, not the model maths (covered by lens-model tests).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
process.env.LENS_SERVICE_TOKEN = 'secret-tok';

const FULL = { ranked: [{ key: 'tomato', productId: 'p1', p: 0.9 }], gate: { look: 'full' } };
const CENTRE = { ranked: [{ key: 'tomato', productId: 'p1', p: 0.8 }], gate: { look: 'centre' } };

class LensBusyError extends Error {
  constructor() {
    super('busy');
    this.code = 'LENS_BUSY';
  }
}

vi.mock('../src/lib/lens-model.js', () => ({
  classify: vi.fn(async () => FULL),
  classifyCentre: vi.fn(async () => CENTRE),
  warmLensModel: vi.fn(async () => true),
  lensModelEnabled: vi.fn(() => true),
  lensModelStatus: vi.fn(() => ({ state: 'ready', error: '' })),
  LensBusyError,
}));

const { app } = await import('../src/lens-server.js');
const lensModel = await import('../src/lib/lens-model.js');

const send = (look) =>
  request(app)
    .post(look ? `/classify?look=${look}` : '/classify')
    .set('x-lens-token', 'secret-tok')
    .set('content-type', 'application/octet-stream')
    .send(Buffer.from('image-bytes'));

beforeEach(() => {
  lensModel.classify.mockClear();
  lensModel.classifyCentre.mockClear();
});
afterEach(() => vi.restoreAllMocks());

describe('GET /health', () => {
  it('reports the service and model state', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.service).toBe('f2f-lens');
    expect(res.body.ok).toBe(true);
    expect(res.body.model).toMatchObject({ enabled: true, state: 'ready' });
  });
});

describe('POST /classify', () => {
  it('refuses a request with no / wrong token', async () => {
    const noTok = await request(app).post('/classify').send(Buffer.from('x'));
    expect(noTok.status).toBe(401);
    const badTok = await request(app)
      .post('/classify')
      .set('x-lens-token', 'nope')
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('x'));
    expect(badTok.status).toBe(401);
    expect(lensModel.classify).not.toHaveBeenCalled();
  });

  it('rejects an empty body', async () => {
    const res = await request(app)
      .post('/classify')
      .set('x-lens-token', 'secret-tok')
      .set('content-type', 'application/octet-stream');
    expect(res.status).toBe(400);
  });

  it('returns the full-look ranking by default', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(FULL);
    expect(lensModel.classify).toHaveBeenCalledOnce();
    expect(lensModel.classifyCentre).not.toHaveBeenCalled();
  });

  it('returns the centre-look ranking when asked', async () => {
    const res = await send('centre');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(CENTRE);
    expect(lensModel.classifyCentre).toHaveBeenCalledOnce();
    expect(lensModel.classify).not.toHaveBeenCalled();
  });

  it('answers 503 when the model is busy', async () => {
    lensModel.classify.mockRejectedValueOnce(new LensBusyError());
    const res = await send();
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('LENS_BUSY');
  });

  it('answers 503 when the model is unavailable (null)', async () => {
    lensModel.classify.mockResolvedValueOnce(null);
    const res = await send();
    expect(res.status).toBe(503);
  });
});
