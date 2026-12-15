/**
 * 14 Dec 2026: our own camera-lens model answers first; Groq is the fallback.
 *
 * Unit: the gate (modelAnswer / modelGuess), softmax, and preprocessing.
 * Route: POST /ai/identify with the model mocked —
 *   sure + allowlisted       -> answered by the model, Groq never called
 *   unsure / not allowlisted -> Groq answers
 *   model throws             -> Groq answers
 *   Groq fails               -> the model's tentative guess (confidence < 0.75), else the old error
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import sharp from 'sharp';

process.env.NODE_ENV = 'test';
process.env.GROQ_API_KEY = process.env.GROQ_API_KEY || 'test-key-not-used';

const GATE = {
  size: 4,
  resize: 4,
  mean: [0.5, 0.5, 0.5],
  std: [0.25, 0.25, 0.25],
  keys: ['tomato', 'okra', 'onion', 'other'],
  productIds: { tomato: 'p_tomato', okra: 'p_okra', onion: 'p_onion', other: null },
  temperature: 1,
  threshold: 0.8,
  allow: ['tomato', 'onion'],
};
const ranked = (pairs) => ({
  gate: GATE,
  ranked: pairs.map(([key, p]) => ({ key, productId: GATE.productIds[key], p })),
});

let modelResult = null;
let modelThrows = false;
let centreResult = null;
let centreThrows = false;
let centreCalls = 0;
let groqCalls = 0;
let groqFails = false;
let groqMode = ''; // '' normal | 'ratelimit' | 'nothing' | 'multi'

vi.mock('../src/lib/lens-model.js', async (orig) => {
  const real = await orig();
  return {
    ...real,
    classify: async () => {
      if (modelThrows) throw new Error('onnx exploded');
      return modelResult;
    },
    withCentreLook: async (_buf, first) => {
      centreCalls++;
      if (centreThrows) throw new Error('second look exploded');
      return centreResult ?? first;
    },
  };
});
vi.mock('../src/lib/identify.js', async (orig) => ({
  ...(await orig()),
  callVision: async () => {
    groqCalls++;
    if (groqMode === 'ratelimit') {
      const e = new Error('groq 429: Rate limit reached');
      e.status = 429;
      throw e;
    }
    if (groqMode === 'nothing') return '{"label":"a person","productId":null,"confidence":0}';
    if (groqMode === 'multi')
      return JSON.stringify({
        items: [
          {
            label: 'yellow cucumber',
            productId: 'p_cucumber',
            related: ['p_papaya'],
            confidence: 0.8,
          },
          { label: 'tomato', productId: 'p_tomato', related: [], confidence: 0.9 },
          { label: 'green mango', productId: null, related: ['p_guava'], confidence: 0.7 },
          { label: 'tomato again', productId: 'p_tomato', related: [], confidence: 0.6 },
        ],
      });
    if (groqFails) {
      const e = new Error('groq 500: upstream');
      e.status = 500;
      throw e;
    }
    return '{"label":"Okra","productId":"p_okra","confidence":0.9}';
  },
}));

const lens = await import('../src/lib/lens-model.js');
const usageMod = await import('../src/lib/ai-usage.js');
const { app } = await import('../src/index.js');
const { listProducts } = await import('../src/store.js');

let token;
let JPEG;
beforeAll(async () => {
  const mobile = '9700000093';
  await request(app).post('/api/v1/auth/otp/request').send({ mobile });
  const v = await request(app).post('/api/v1/auth/otp/verify').send({ mobile, otp: '123456' });
  token = v.body.accessToken;
  JPEG = (
    await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 30, b: 30 } },
    })
      .jpeg()
      .toBuffer()
  ).toString('base64');
});
beforeEach(async () => {
  modelResult = null;
  modelThrows = false;
  centreResult = null;
  centreThrows = false;
  centreCalls = 0;
  groqCalls = 0;
  groqFails = false;
  groqMode = '';
  (await import('../src/routes/ai.js')).__resetGroqRest();
});

const identify = () =>
  request(app)
    .post('/api/v1/ai/identify')
    .set({ Authorization: `Bearer ${token}` })
    .send({ imageBase64: JPEG, contentType: 'image/jpeg' });

describe('the gate (pure)', () => {
  const products = () => listProducts();

  it('answers when sure, allowlisted and in the catalogue', () => {
    const a = lens.modelAnswer(
      ranked([
        ['tomato', 0.93],
        ['onion', 0.05],
        ['okra', 0.02],
      ]),
      products(),
    );
    expect(a.via).toBe('model');
    expect(a.product.id).toBe('p_tomato');
    expect(a.confidence).toBe(0.93);
    expect(a.alternatives.map((p) => p.id)).toEqual(['p_onion']);
  });

  it('refuses below the threshold', () => {
    expect(
      lens.modelAnswer(
        ranked([
          ['tomato', 0.79],
          ['onion', 0.21],
        ]),
        products(),
      ),
    ).toBeNull();
  });

  it("a product's own lower line replaces the general one (proved on test photos)", () => {
    const gate = { ...GATE, productThreshold: { onion: 0.7 } };
    const r = (p) => ({
      ...ranked([
        ['onion', p],
        ['tomato', 1 - p],
      ]),
      gate,
    });
    expect(lens.modelAnswer(r(0.72), products()).product.id).toBe('p_onion');
    expect(lens.modelAnswer(r(0.65), products())).toBeNull();
    // Others keep the general line (0.8 here).
    const t = {
      ...ranked([
        ['tomato', 0.75],
        ['onion', 0.25],
      ]),
      gate,
    };
    expect(lens.modelAnswer(t, products())).toBeNull();
  });

  it("when Groq answered, our model's different guess becomes the first alternative", () => {
    const ps = products();
    const groq = { product: ps.find((p) => p.id === 'p_okra'), alternatives: [], label: 'Okra' };
    const out = lens.withOwnAlternative(groq, ranked([['tomato', 0.7]]), ps);
    expect(out.product.id).toBe('p_okra');
    expect(out.alternatives.map((p) => p.id)).toEqual(['p_tomato']);
    // Same product, unsure, "other", or no result: unchanged.
    expect(lens.withOwnAlternative(groq, ranked([['okra', 0.9]]), ps)).toBe(groq);
    expect(lens.withOwnAlternative(groq, ranked([['tomato', 0.4]]), ps)).toBe(groq);
    expect(lens.withOwnAlternative(groq, ranked([['other', 0.9]]), ps)).toBe(groq);
    expect(lens.withOwnAlternative(groq, null, ps)).toBe(groq);
  });

  it('refuses a product that is not on the allowlist, however sure', () => {
    expect(lens.modelAnswer(ranked([['okra', 0.99]]), products())).toBeNull();
  });

  it('a product with lookalikes needs its own, higher confidence', () => {
    const gate = { ...GATE, productThreshold: { tomato: 0.98 } };
    const r = (p) => ({
      ...ranked([
        ['tomato', p],
        ['onion', 1 - p],
      ]),
      gate,
    });
    expect(lens.modelAnswer(r(0.95), products())).toBeNull();
    expect(lens.modelAnswer(r(0.985), products()).product.id).toBe('p_tomato');
    // Products without their own threshold keep the gate's.
    const o = {
      ...ranked([
        ['onion', 0.85],
        ['tomato', 0.15],
      ]),
      gate,
    };
    expect(lens.modelAnswer(o, products()).product.id).toBe('p_onion');
  });

  it('refuses "other" and products missing from today\'s catalogue', () => {
    expect(lens.modelAnswer(ranked([['other', 0.99]]), products())).toBeNull();
    const notLive = products().filter((p) => p.id !== 'p_tomato');
    expect(lens.modelAnswer(ranked([['tomato', 0.99]]), notLive)).toBeNull();
  });

  it('refuses when there is no result or no gate', () => {
    expect(lens.modelAnswer(null, products())).toBeNull();
    expect(lens.modelAnswer({ ranked: [] }, products())).toBeNull();
    expect(
      lens.modelAnswer(
        { ranked: [{ key: 'tomato', productId: 'p_tomato', p: 1 }] },
        products(),
        null,
      ),
    ).toBeNull();
  });

  it('a guess is never shown as sure (capped at 0.6) and needs at least 0.15', () => {
    const g = lens.modelGuess(ranked([['okra', 0.9]]), products());
    expect(g.via).toBe('model-guess');
    expect(g.confidence).toBeLessThan(0.75);
    expect(lens.modelGuess(ranked([['okra', 0.4]]), products()).product.id).toBe('p_okra');
    expect(lens.modelGuess(ranked([['okra', 0.1]]), products())).toBeNull();
    expect(lens.modelGuess(ranked([['other', 0.9]]), products())).toBeNull();
  });

  it('when "other" comes first, the best of OUR products is still the guess', () => {
    const g = lens.modelGuess(
      ranked([
        ['other', 0.6],
        ['onion', 0.3],
        ['tomato', 0.1],
      ]),
      products(),
    );
    expect(g.product.id).toBe('p_onion');
    expect(g.alternatives.map((p) => p.id)).toEqual(['p_tomato']);
  });
});

describe('Groq paused (LENS_GROQ=off): our model answers alone (pure)', () => {
  const products = () => listProducts();

  it('LENS_GROQ: unset keeps Groq on; off, typed any forgiving way, pauses it', () => {
    expect(lens.lensGroqEnabled({})).toBe(true);
    expect(lens.lensGroqEnabled({ NODE_ENV: 'production' })).toBe(true);
    for (const v of ['on', ' ON ', 'true', '1', 'maybe', ''])
      expect(lens.lensGroqEnabled({ LENS_GROQ: v })).toBe(true);
    for (const v of ['off', ' off ', '"off"', "'OFF'", 'false', '0', 'no'])
      expect(lens.lensGroqEnabled({ LENS_GROQ: v })).toBe(false);
  });

  it('below the gate: its best product, marked a guess, with its own next guesses as related', () => {
    const g = lens.modelOnly(
      ranked([
        ['okra', 0.5],
        ['onion', 0.3],
        ['tomato', 0.004], // under the related floor: left to name/category fill
      ]),
      products(),
    );
    expect(g).toMatchObject({ via: 'model-guess', label: 'Okra' });
    expect(g.product.id).toBe('p_okra');
    expect(g.confidence).toBe(0.5);
    expect(g.alternatives.map((p) => p.id)).toEqual(['p_onion']);
  });

  it('a very sure product off the allowlist is still only a guess (never shown as sure)', () => {
    const g = lens.modelOnly(ranked([['okra', 0.99]]), products());
    expect(g.via).toBe('model-guess');
    expect(g.confidence).toBeLessThan(0.75);
  });

  it('even a faint guess is given (no floor), and "other" first still names our best product', () => {
    expect(lens.modelOnly(ranked([['okra', 0.05]]), products()).product.id).toBe('p_okra');
    const g = lens.modelOnly(
      ranked([
        ['other', 0.9],
        ['tomato', 0.06],
        ['onion', 0.04],
      ]),
      products(),
    );
    expect(g.product.id).toBe('p_tomato');
    expect(g.alternatives.map((p) => p.id)).toEqual(['p_onion']);
  });

  it('a sure, allowlisted answer stays sure, now with its next guesses beside it', () => {
    const g = lens.modelOnly(
      ranked([
        ['tomato', 0.9],
        ['onion', 0.06],
        ['okra', 0.04],
      ]),
      products(),
    );
    expect(g.via).toBe('model');
    expect(g.confidence).toBe(0.9);
    expect(g.alternatives.map((p) => p.id)).toEqual(['p_onion', 'p_okra']);
  });

  it('no result (model off, missing or crashed) gives nothing', () => {
    expect(lens.modelOnly(null, products())).toBeNull();
    expect(lens.modelOnly(ranked([['other', 1]]), products())).toBeNull();
  });
});

describe('produce we know but do not sell (gate.names)', () => {
  const G = {
    ...GATE,
    keys: ['tomato', 'okra', 'onion', 'ivygourd', 'other'],
    names: { ivygourd: 'Ivy gourd (dondakaya, tindora)' },
    unsoldThreshold: 0.6,
  };
  const r = (pairs) => ({
    gate: G,
    ranked: pairs.map(([key, p]) => ({ key, productId: GATE.productIds[key] ?? null, p })),
  });
  const products = [
    { id: 'p_tomato', name: 'Tomato' },
    { id: 'p_okra', name: "Lady's Finger" },
  ];
  const sure = r([
    ['ivygourd', 0.9],
    ['okra', 0.06],
    ['tomato', 0.03],
  ]);

  it('is named, with no product, our closest products beside it, and worded as a best guess', () => {
    for (const out of [
      lens.unsoldAnswer(sure, products),
      lens.modelAnswer(sure, products),
      lens.modelGuess(sure, products),
      lens.modelOnly(sure, products),
    ]) {
      expect(out).toMatchObject({
        product: null,
        label: 'Ivy gourd (dondakaya, tindora)',
        via: 'model-unsold',
      });
      expect(out.confidence).toBeLessThan(0.75);
      expect(out.alternatives.map((p) => p.id)).toEqual(['p_okra', 'p_tomato']);
    }
  });

  it('below its line, the best of OUR products is the guess, as before', () => {
    const weak = r([
      ['ivygourd', 0.5],
      ['okra', 0.4],
    ]);
    expect(lens.unsoldAnswer(weak, products)).toBeNull();
    expect(lens.modelOnly(weak, products)).toMatchObject({ product: { id: 'p_okra' } });
  });

  it('once we sell it (same name or other name), that product is offered as a guess', () => {
    const now = [...products, { id: 'p_new', name: 'Tindora fresh', aliases: ['Dondakaya'] }];
    expect(lens.modelOnly(sure, now)).toMatchObject({
      product: { id: 'p_new' },
      via: 'model-guess',
    });
    // A product that only shares a word is not the same thing.
    const other = [...products, { id: 'p_bottle', name: 'Bottle gourd', aliases: ['gourd'] }];
    expect(lens.modelOnly(sure, other).product).toBeNull();
  });

  it('never for "other", an unnamed class, or a gate without names or a line', () => {
    expect(lens.unsoldAnswer(r([['other', 0.99]]), products)).toBeNull();
    expect(lens.unsoldAnswer(sure, products, GATE)).toBeNull();
    expect(lens.unsoldAnswer(sure, products, { ...G, unsoldThreshold: undefined })).toBeNull();
    expect(lens.unsoldAnswer(null, products)).toBeNull();
  });
});

describe('maths', () => {
  it('the learned head: features scaled to length 1, then weights and offsets', () => {
    const head = {
      n: 2,
      dim: 2,
      weights: Float32Array.from([1, 0, 0, 2]),
      bias: Float32Array.from([0, 0.5]),
    };
    const z = lens.applyHead(Float32Array.from([3, 4]), head);
    expect(z[0]).toBeCloseTo(0.6);
    expect(z[1]).toBeCloseTo(2.1);
    expect(() => lens.applyHead(Float32Array.from([1, 2, 3]), head)).toThrow(/expects 2/);
  });

  it('softmax sums to 1 and respects temperature', () => {
    const p = lens.softmax([2, 1, 0]);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    expect(p[0]).toBeGreaterThan(p[1]);
    const flat = lens.softmax([2, 1, 0], 10);
    expect(flat[0] - flat[2]).toBeLessThan(p[0] - p[2]);
    expect(lens.softmax([1000, 0]).every(Number.isFinite)).toBe(true);
  });

  it('preprocess gives CHW, ImageNet-normalised floats of the right size', async () => {
    const buf = await sharp({
      create: { width: 10, height: 6, channels: 4, background: { r: 255, g: 0, b: 128, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const x = await lens.preprocess(buf, GATE);
    expect(x.length).toBe(3 * 4 * 4);
    expect(x[0]).toBeCloseTo((1 - 0.5) / 0.25, 2); // red plane
    expect(x[16]).toBeCloseTo((0 - 0.5) / 0.25, 2); // green plane
    expect(x[32]).toBeCloseTo((128 / 255 - 0.5) / 0.25, 1); // blue plane
  });

  it('production runs the model only with LENS_MODEL=on; off always wins', () => {
    expect(lens.lensModelEnabled({ NODE_ENV: 'production' })).toBe(false);
    expect(lens.lensModelEnabled({ NODE_ENV: 'production', LENS_MODEL: 'on' })).toBe(true);
    expect(lens.lensModelEnabled({ NODE_ENV: 'production', LENS_MODEL: 'ON' })).toBe(true);
    expect(lens.lensModelEnabled({ NODE_ENV: 'production', LENS_MODEL: 'off' })).toBe(false);
    expect(lens.lensModelEnabled({ NODE_ENV: 'development' })).toBe(true);
    expect(lens.lensModelEnabled({ NODE_ENV: 'test', LENS_MODEL: 'off' })).toBe(false);
  });

  it('LENS_MODEL typed with spaces, quotes or as true/1 still counts', () => {
    for (const v of [' on', 'on ', '"on"', "'on'", ' "ON" ', 'true', '1', 'yes']) {
      expect(lens.lensModelEnabled({ NODE_ENV: 'production', LENS_MODEL: v })).toBe(true);
    }
    for (const v of [' off ', '"off"', 'false', '0', 'no']) {
      expect(lens.lensModelEnabled({ NODE_ENV: 'development', LENS_MODEL: v })).toBe(false);
    }
    expect(lens.lensModelEnabled({ NODE_ENV: 'production', LENS_MODEL: 'maybe' })).toBe(false);
  });

  it('reports off / failed status for the admin page', () => {
    const prev = process.env.LENS_MODEL;
    process.env.LENS_MODEL = 'off';
    expect(lens.lensModelStatus()).toEqual({ state: 'off', error: '' });
    if (prev === undefined) delete process.env.LENS_MODEL;
    else process.env.LENS_MODEL = prev;
  });

  it('the shipped gate file matches the model and the catalogue', async () => {
    const { readFileSync } = await import('node:fs');
    const gate = JSON.parse(
      readFileSync(new URL('../models/lens/gate.json', import.meta.url), 'utf8'),
    );
    expect(gate.keys).toContain('other');
    expect(gate.threshold).toBeGreaterThanOrEqual(0.5);
    for (const k of gate.allow) {
      expect(gate.keys).toContain(k);
      expect(gate.productIds[k]).toMatch(/^p_/);
    }
    for (const [k, t] of Object.entries(gate.productThreshold || {})) {
      expect(gate.keys).toContain(k);
      // Never below 0.7: a product's own line is only ever loosened that far, on test evidence.
      expect(t).toBeGreaterThanOrEqual(0.7);
      expect(t).toBeLessThan(1);
    }
    // Every class is either a product, a named thing we do not sell, or "other".
    for (const k of gate.keys)
      if (k !== 'other')
        expect(Boolean(gate.productIds[k]) !== Boolean(gate.names?.[k])).toBe(true);
    for (const n of Object.values(gate.names || {})) expect(n.length).toBeLessThanOrEqual(60);
  });

  it('the real model loads and does not answer a blank photo by itself', async () => {
    const photo = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
      .jpeg()
      .toBuffer();
    // A black square: the real model must NOT be sure enough to answer it alone.
    const real = await vi.importActual('../src/lib/lens-model.js');
    const r = await real.classify(photo);
    expect(r).not.toBeNull();
    expect(real.modelAnswer(r, listProducts())).toBeNull();
  });

  it('the second look runs on the real model: same classes, still a probability, any photo shape', async () => {
    const real = await vi.importActual('../src/lib/lens-model.js');
    for (const [w, h] of [
      [300, 200],
      [120, 400],
      [3, 3],
    ]) {
      const photo = await sharp({
        create: { width: w, height: h, channels: 4, background: '#c84' },
      })
        .png()
        .toBuffer();
      const first = await real.classify(photo);
      const both = await real.withCentreLook(photo, first);
      expect(both.ranked.map((r) => r.key).sort()).toEqual(first.ranked.map((r) => r.key).sort());
      expect(both.ranked.reduce((a, r) => a + r.p, 0)).toBeCloseTo(1, 4);
      expect(both.ranked[0].p).toBeGreaterThanOrEqual(both.ranked[1].p);
    }
    expect(await real.withCentreLook(Buffer.from('x'), null)).toBeNull();
  });
});

describe('POST /ai/identify: own model first, Groq as fallback', () => {
  it('a sure, allowlisted answer comes from our model and Groq is not asked', async () => {
    modelResult = ranked([
      ['tomato', 0.95],
      ['onion', 0.04],
    ]);
    const r = await identify();
    expect(r.status).toBe(200);
    expect(r.body.via).toBe('model');
    expect(r.body.product.id).toBe('p_tomato');
    expect(groqCalls).toBe(0);
  });

  it('an unsure answer goes to Groq', async () => {
    modelResult = ranked([
      ['tomato', 0.55],
      ['onion', 0.45],
    ]);
    const r = await identify();
    expect(r.status).toBe(200);
    expect(r.body.via).toBe('id');
    expect(r.body.product.id).toBe('p_okra');
    expect(groqCalls).toBe(1);
  });

  it('a product off the allowlist goes to Groq', async () => {
    modelResult = ranked([['okra', 0.99]]);
    const r = await identify();
    expect(r.body.via).toBe('id');
    expect(groqCalls).toBe(1);
  });

  it("Groq's answer carries our model's different guess as the first alternative", async () => {
    modelResult = ranked([['tomato', 0.7]]); // unsure, so Groq answers (okra)
    const r = await identify();
    expect(r.body.product.id).toBe('p_okra');
    expect(r.body.alternatives[0].id).toBe('p_tomato');
  });

  it('no model (files missing / switched off) goes to Groq', async () => {
    modelResult = null;
    const r = await identify();
    expect(r.body.via).toBe('id');
    expect(groqCalls).toBe(1);
  });

  it('a model crash goes to Groq, not to an error', async () => {
    modelThrows = true;
    const r = await identify();
    expect(r.status).toBe(200);
    expect(r.body.via).toBe('id');
    expect(groqCalls).toBe(1);
  });

  it("when Groq fails, the model's tentative guess is offered", async () => {
    groqFails = true;
    modelResult = ranked([
      ['okra', 0.7],
      ['tomato', 0.2],
    ]);
    const r = await identify();
    expect(r.status).toBe(200);
    expect(r.body.via).toBe('model-guess');
    expect(r.body.product.id).toBe('p_okra');
    expect(r.body.confidence).toBeLessThan(0.75);
  });

  it('Groq rate-limited: Drishti answers, and Groq is skipped for the next minute', async () => {
    groqMode = 'ratelimit';
    modelResult = ranked([
      ['other', 0.6],
      ['onion', 0.3],
    ]);
    const a = await identify();
    expect(a.status).toBe(200);
    expect(a.body.by).toBe('Drishti');
    expect(a.body.product.id).toBe('p_onion');
    expect(groqCalls).toBe(1);
    groqMode = '';
    const b = await identify();
    expect(b.body.by).toBe('Drishti');
    expect(groqCalls).toBe(1); // resting: not asked again
  });

  it('Groq recognised nothing we sell: a fair Drishti guess is offered, a faint one is not', async () => {
    groqMode = 'nothing';
    modelResult = ranked([
      ['onion', 0.4],
      ['other', 0.3],
    ]);
    const a = await identify();
    expect(a.body.by).toBe('Drishti');
    expect(a.body.via).toBe('model-guess');
    modelResult = ranked([
      ['other', 0.8],
      ['onion', 0.2],
    ]);
    const b = await identify();
    expect(b.body.product).toBeNull(); // Groq may be right that it is not produce
    expect(b.body.by).toBe('G');
  });

  it('when Groq fails and the model has nothing, the old error stands', async () => {
    groqFails = true;
    modelResult = ranked([['other', 0.9]]);
    const r = await identify();
    expect(r.status).toBe(502);
  });

  it('with no Groq key, a sure model still answers; an unsure one gets the old 501', async () => {
    const kept = process.env.GROQ_API_KEY;
    delete process.env.GROQ_API_KEY;
    try {
      modelResult = ranked([['tomato', 0.95]]);
      const ok = await identify();
      expect(ok.status).toBe(200);
      expect(ok.body.via).toBe('model');
      modelResult = ranked([['other', 0.95]]);
      const no = await identify();
      expect(no.status).toBe(501);
      expect(groqCalls).toBe(0);
    } finally {
      process.env.GROQ_API_KEY = kept;
    }
  });

  it('the response shape is the old one plus `by` and `items`', async () => {
    modelResult = ranked([['tomato', 0.95]]);
    const r = await identify();
    expect(Object.keys(r.body).sort()).toEqual([
      'alternatives',
      'by',
      'confidence',
      'items',
      'label',
      'product',
      'via',
    ]);
    // Our model's answer is one item, with related products filled from the catalogue.
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0].product.id).toBe('p_tomato');
    expect(r.body.items[0].related.length).toBeGreaterThanOrEqual(3);
    expect(r.body.items[0].related.map((p) => p.id)).not.toContain('p_tomato');
  });
});

describe('who answered: shown in the app, recorded for the admin', () => {
  const usage = () => usageMod.eventsBetween('2000-01-01', '2999-12-31').events;
  // Its own account and network: the earlier tests used up the first one's 15 photos per 5 minutes.
  const IP = '203.0.113.77';
  let tok2;
  beforeAll(async () => {
    const mobile = '9700000094';
    await request(app).post('/api/v1/auth/otp/request').set('X-Forwarded-For', IP).send({ mobile });
    const v = await request(app)
      .post('/api/v1/auth/otp/verify')
      .set('X-Forwarded-For', IP)
      .send({ mobile, otp: '123456' });
    tok2 = v.body.accessToken;
  });
  const identify = () =>
    request(app)
      .post('/api/v1/ai/identify')
      .set({ Authorization: `Bearer ${tok2}`, 'X-Forwarded-For': IP })
      .send({ imageBase64: JPEG, contentType: 'image/jpeg' });
  beforeEach(() => usageMod.__resetAiUsage());

  it('our model answering is labelled Drishti and recorded as the answer shown', async () => {
    modelResult = ranked([['tomato', 0.95]]);
    const r = await identify();
    expect(r.body.by).toBe('Drishti');
    const ev = usage().filter((e) => e.f === 'lens');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ e: 'own', m: 'Drishti v2', k: 'local', ok: true, win: true });
    expect(ev[0].c).toBeTruthy(); // which customer
    expect(ev[0].ms).toBeGreaterThanOrEqual(0);
  });

  it('Groq answering is labelled G; our model is still recorded, as not shown', async () => {
    modelResult = ranked([['tomato', 0.55]]);
    const r = await identify();
    expect(r.body.by).toBe('G');
    const own = usage().find((e) => e.e === 'own');
    expect(own).toMatchObject({ ok: true, gp: 0.55 }); // how sure it was, not what it saw
    expect(own.win).toBeUndefined();
  });

  it("our model's guess after Groq failed is labelled Drishti and marked a guess", async () => {
    groqFails = true;
    modelResult = ranked([['okra', 0.7]]);
    const r = await identify();
    expect(r.body.by).toBe('Drishti');
    expect(usage().find((e) => e.e === 'own')).toMatchObject({ win: true, g: true });
  });

  it('a model that did not load is recorded as such, and Groq answers', async () => {
    modelResult = null; // classify() returns null when the model could not be loaded
    const r = await identify();
    expect(r.body.by).toBe('G');
    expect(usage().find((e) => e.e === 'own')).toMatchObject({ ok: false, st: 'model not loaded' });
  });

  it('a model crash is recorded as a failed own call', async () => {
    modelThrows = true;
    await identify();
    expect(usage().find((e) => e.e === 'own')).toMatchObject({ ok: false, st: 'error' });
  });

  it('no photo and no reply text is ever recorded', async () => {
    modelResult = ranked([['tomato', 0.95]]);
    await identify();
    const raw = JSON.stringify(usage());
    expect(raw).not.toContain(JPEG.slice(0, 40));
    expect(raw).not.toMatch(/tomato/i);
  });

  it('the admin report counts who answered each photo, and needs an admin', async () => {
    modelResult = ranked([['tomato', 0.95]]);
    await identify();
    modelResult = ranked([['tomato', 0.5]]);
    await identify();
    const TOKEN = process.env.ADMIN_TOKEN || 'test-admin-token';
    process.env.ADMIN_TOKEN = TOKEN;
    const no = await request(app).get('/api/v1/admin/ai-usage');
    expect([401, 403]).toContain(no.status);
    const r = await request(app).get('/api/v1/admin/ai-usage').set('x-admin-token', TOKEN);
    expect(r.status).toBe(200);
    expect(r.body.lens).toMatchObject({ photos: 2, own: 1, outside: 0 });
    expect(r.body.lens.sure).toMatchObject({ from95: 1, under50: 0, from50: 1, notLoaded: 0 });
    expect(r.body.recent.find((e) => e.engine === 'own').ownSure).toBeGreaterThan(0);
    expect(r.body.services.ownModel).toHaveProperty('state');
    expect(r.body.byModel.find((m) => m.engine === 'own')).toMatchObject({ calls: 2, shown: 1 });
    expect(r.body.topCustomers[0].requests).toBe(2);
    expect(r.body.topCustomers[0].mobile).not.toContain('9700000094');
    expect(r.body.services.ownModel.name).toBe('Drishti');
  });

  it('several items in one photo come back as separate items, each with related products', async () => {
    groqMode = 'multi';
    modelResult = ranked([
      ['tomato', 0.4],
      ['onion', 0.2],
    ]);
    const r = await identify();
    expect(r.body.by).toBe('G');
    expect(r.body.items.map((i) => i.product?.id ?? i.label)).toEqual([
      'p_cucumber',
      'p_tomato',
      'green mango',
      'p_tomato',
    ]);
    // The first item carries our model's guesses among its related products.
    expect(r.body.items[0].related.map((p) => p.id)).toEqual(expect.arrayContaining(['p_tomato']));
    for (const it of r.body.items) expect(it.related.length).toBeLessThanOrEqual(4);
    // A product we do not sell is named, with nothing pretended.
    expect(r.body.items[2].product).toBeNull();
    // The old one-answer fields repeat the first item.
    expect(r.body.product.id).toBe('p_cucumber');
  });
});

describe('POST /ai/identify with Groq paused (LENS_GROQ=off)', () => {
  const usage = () => usageMod.eventsBetween('2000-01-01', '2999-12-31').events;
  const IP = '203.0.113.78';
  let tok3;
  beforeAll(async () => {
    const mobile = '9700000095';
    await request(app).post('/api/v1/auth/otp/request').set('X-Forwarded-For', IP).send({ mobile });
    const v = await request(app)
      .post('/api/v1/auth/otp/verify')
      .set('X-Forwarded-For', IP)
      .send({ mobile, otp: '123456' });
    tok3 = v.body.accessToken;
  });
  const identify = (body = { imageBase64: JPEG, contentType: 'image/jpeg' }) =>
    request(app)
      .post('/api/v1/ai/identify')
      .set({ Authorization: `Bearer ${tok3}`, 'X-Forwarded-For': IP })
      .send(body);
  beforeEach(() => {
    process.env.LENS_GROQ = 'off';
    usageMod.__resetAiUsage();
  });
  afterEach(() => {
    delete process.env.LENS_GROQ;
  });

  it("an unsure photo gets Drishti's guess and related row from its own ranking; Groq is never asked", async () => {
    modelResult = ranked([
      ['okra', 0.45],
      ['onion', 0.3],
      ['tomato', 0.2],
    ]);
    const r = await identify();
    expect(r.status).toBe(200);
    expect(groqCalls).toBe(0);
    expect(r.body).toMatchObject({ by: 'Drishti', via: 'model-guess', confidence: 0.45 });
    expect(r.body.product.id).toBe('p_okra');
    // Its own next guesses first, in its order; the rest filled by name and category.
    expect(r.body.items[0].related.slice(0, 2).map((p) => p.id)).toEqual(['p_onion', 'p_tomato']);
    expect(r.body.items[0].related.length).toBeGreaterThanOrEqual(3);
    expect(r.body.items[0].related.length).toBeLessThanOrEqual(4);
  });

  it('produce we do not sell is named, with similar products and no product of its own', async () => {
    const gate = { ...GATE, names: { mango: 'Mango (mamidi)' }, unsoldThreshold: 0.6 };
    modelResult = {
      gate,
      ranked: [
        { key: 'mango', productId: null, p: 0.8 },
        { key: 'tomato', productId: 'p_tomato', p: 0.1 },
      ],
    };
    const r = await identify();
    expect(r.status).toBe(200);
    expect(groqCalls).toBe(0);
    expect(r.body).toMatchObject({ label: 'Mango (mamidi)', product: null, by: 'Drishti' });
    expect(r.body.items[0].product).toBeNull();
    expect(r.body.items[0].related[0].id).toBe('p_tomato');
    // The usage record still never says what the photo showed.
    expect(JSON.stringify(usage())).not.toMatch(/mango/i);
  });

  it('not sure: a second look at the middle reorders the guess; a sure answer skips it', async () => {
    modelResult = ranked([
      ['tomato', 0.4],
      ['okra', 0.3],
    ]);
    centreResult = ranked([
      ['okra', 0.6],
      ['tomato', 0.3],
    ]);
    const r = await identify();
    expect(centreCalls).toBe(1);
    expect(r.body.product.id).toBe('p_okra');
    expect(r.body.via).toBe('model-guess');
    // The two looks together can never make an unsure photo "sure".
    centreResult = ranked([['tomato', 0.99]]);
    const r2 = await identify();
    expect(r2.body.via).toBe('model-guess');
    expect(r2.body.confidence).toBeLessThan(0.75);
    centreCalls = 0;
    modelResult = ranked([['tomato', 0.95]]);
    await identify();
    expect(centreCalls).toBe(0);
  });

  it('a failed second look keeps the first', async () => {
    modelResult = ranked([['okra', 0.4]]);
    centreThrows = true;
    const r = await identify();
    expect(r.status).toBe(200);
    expect(r.body.product.id).toBe('p_okra');
  });

  it("a sure answer is still Drishti's, and Groq is never asked", async () => {
    modelResult = ranked([['tomato', 0.95]]);
    const r = await identify();
    expect(r.body).toMatchObject({ by: 'Drishti', via: 'model' });
    expect(groqCalls).toBe(0);
  });

  it('even when Groq is failing, nothing is sent to it', async () => {
    groqFails = true;
    groqMode = 'ratelimit';
    modelResult = ranked([['okra', 0.2]]);
    const r = await identify();
    expect(r.status).toBe(200);
    expect(groqCalls).toBe(0);
  });

  it('no model (not loaded or crashed): a plain "not available", still without Groq', async () => {
    modelResult = null;
    const r = await identify();
    expect(r.status).toBe(503);
    expect(groqCalls).toBe(0);
    modelThrows = true;
    const r2 = await identify();
    expect(r2.status).toBe(503);
    expect(groqCalls).toBe(0);
    expect(
      usage()
        .filter((e) => e.e === 'own')
        .every((e) => e.ok === false),
    ).toBe(true);
  });

  it("usage is recorded as Drishti's guess, without the product it saw", async () => {
    modelResult = ranked([
      ['okra', 0.45],
      ['onion', 0.3],
    ]);
    await identify();
    const ev = usage().filter((e) => e.f === 'lens');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ e: 'own', win: true, g: true, gp: 0.45 });
    expect(JSON.stringify(ev)).not.toMatch(/okra|onion|lady/i);
  });

  it('a gallery PNG takes the same path; a fake image and an oversize body are still refused', async () => {
    modelResult = ranked([['tomato', 0.95]]);
    const png = (
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#c33' } })
        .png()
        .toBuffer()
    ).toString('base64');
    expect((await identify({ imageBase64: png, contentType: 'image/png' })).status).toBe(200);
    const fake = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'.repeat(4)).toString(
      'base64',
    );
    expect((await identify({ imageBase64: fake, contentType: 'image/png' })).status).toBe(422);
    expect(
      (await identify({ imageBase64: 'A'.repeat(4 * 1024 * 1024 + 4), contentType: 'image/jpeg' }))
        .status,
    ).toBe(422);
    expect((await identify({ imageBase64: png, contentType: 'image/heic' })).status).toBe(422);
    expect(groqCalls).toBe(0);
  });

  it('the admin page shows the switch', async () => {
    const TOKEN = process.env.ADMIN_TOKEN || 'test-admin-token';
    process.env.ADMIN_TOKEN = TOKEN;
    const off = await request(app).get('/api/v1/admin/ai-usage').set('x-admin-token', TOKEN);
    expect(off.body.services.lensGroq).toBe(false);
    delete process.env.LENS_GROQ;
    const on = await request(app).get('/api/v1/admin/ai-usage').set('x-admin-token', TOKEN);
    expect(on.body.services.lensGroq).toBe(true);
  });
});
