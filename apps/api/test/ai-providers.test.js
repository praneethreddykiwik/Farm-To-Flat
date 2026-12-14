/**
 * A second AI service (8 Dec 2026): the order services are tried in, what makes the next one take
 * over, where photos may go, and that a key never leaves the server.
 *
 * No AI service is reached: global fetch is stubbed and every call is recorded. The keys are fakes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

process.env.NODE_ENV = 'test';
const AI_ENV = [
  'GROQ_API_KEY',
  'GEMINI_API_KEY',
  'TOGETHER_API_KEY',
  'AI_CUSTOM_API_KEY',
  'AI_CUSTOM_BASE_URL',
  'AI_CUSTOM_MODEL',
  'AI_CUSTOM_VISION_MODEL',
  'AI_PROVIDER_ORDER',
  'AI_ATTEMPT_TIMEOUT_MS',
  'GROQ_MODEL',
  'GROQ_VISION_MODEL',
  'GEMINI_MODEL',
  'GEMINI_VISION_MODEL',
  'TOGETHER_MODEL',
  'TOGETHER_VISION_MODEL',
];
for (const k of [
  ...AI_ENV,
  'SENTRY_DSN',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'MSG91_AUTH_KEY',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'DATABASE_URL',
  'DIRECT_URL',
  'REDIS_URL',
  'CORS_ORIGIN',
  'ORIGIN_SHARED_SECRET',
  'ADMIN_TOKEN',
])
  process.env[k] = '';

const KEYS = {
  groq: 'fake-groq-key-AAAAAAAA',
  gemini: 'fake-gemini-key-BBBBBBBB',
  together: 'fake-together-key-CCCCCCCC',
  custom: 'fake-custom-key-DDDDDDDD',
};
const ALL_KEYS = new RegExp(Object.values(KEYS).join('|'));

/** host → what that service does next: a status + body, or a function for anything stranger. */
let behave = {};
const calls = [];
const hostOf = (u) => new URL(u).host;
const SERVICE = {
  'api.groq.com': 'groq',
  'generativelanguage.googleapis.com': 'gemini',
  'api.together.xyz': 'together',
  'ai.example.com': 'custom',
};
const openaiReply = (content) => ({ choices: [{ message: { content } }] });
const geminiReply = (text) => ({ candidates: [{ content: { parts: [{ text }] } }] });
const reply = (service, text) => (service === 'gemini' ? geminiReply(text) : openaiReply(text));

vi.stubGlobal('fetch', async (url, init) => {
  const u = String(url);
  const service = SERVICE[hostOf(u)];
  if (!service) throw new Error(`TEST: unexpected outbound call to ${hostOf(u)}`);
  calls.push({ service, url: u, headers: init.headers, body: JSON.parse(init.body) });
  const b = behave[service];
  if (typeof b === 'function') return b(init);
  const { status = 200, text = '{}', raw } = b || {};
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => (raw !== undefined ? JSON.parse(raw) : reply(service, text)),
    text: async () => (status >= 400 ? text : ''),
  };
});

const { app } = await import('../src/index.js');
const { addStaff } = await import('../src/access-store.js');
const { __resetSpend, dailyUsage } = await import('../src/lib/spend-cap.js');
const ai = await import('../src/lib/ai-providers.js');
const { suggestProductNames } = await import('../src/lib/suggest-names.js');

const setEnv = (o) => {
  for (const k of AI_ENV) process.env[k] = '';
  Object.assign(process.env, o);
};
const names = (kind) => ai.aiProviders(kind).map((p) => p.name);
const called = () => calls.map((c) => c.service);

let logs;
beforeEach(() => {
  setEnv({});
  behave = {};
  calls.length = 0;
  process.env.DAILY_AI_CALL_CAP = '100000';
  __resetSpend();
  logs = [];
  for (const level of ['log', 'warn', 'error'])
    vi.spyOn(console, level).mockImplementation((...a) => logs.push(a.map(String).join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]).toString(
  'base64',
);
let seq = 0;
async function signIn({ staff = false } = {}) {
  seq += 1;
  const mobile = `97${String(52000000 + seq).padStart(8, '0')}`;
  const ip = `198.51.${Math.floor(seq / 250)}.${(seq % 250) + 1}`;
  if (staff) addStaff({ mobile, role: 'SUPER_ADMIN', name: 'Chain test', aiAccess: true });
  await request(app).post('/api/v1/auth/otp/request').set('X-Forwarded-For', ip).send({ mobile });
  const v = await request(app)
    .post('/api/v1/auth/otp/verify')
    .set('X-Forwarded-For', ip)
    .send({ mobile, otp: '123456' });
  expect(v.status).toBe(200);
  return { Authorization: `Bearer ${v.body.accessToken}`, 'X-Forwarded-For': ip };
}
const plan = async (headers) =>
  request(app)
    .post('/api/v1/ai/plan')
    .set(headers ?? (await signIn({ staff: true })))
    .send({ horizon: 'day', request: 'light dinner' });
const identify = async () =>
  request(app)
    .post('/api/v1/ai/identify')
    .set(await signIn())
    .send({ imageBase64: JPEG, contentType: 'image/jpeg' });

describe('which services are used, and in what order', () => {
  it('no key, or an empty one, means no service', () => {
    expect(names('text')).toEqual([]);
    expect(names('vision')).toEqual([]);
    setEnv({ GROQ_API_KEY: '   ' });
    expect(ai.aiReady('text')).toBe(false);
  });

  it('Groq alone: Groq for text and for photos, with the models the app has always used', () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    const [t] = ai.aiProviders('text');
    const [v] = ai.aiProviders('vision');
    expect([t.name, t.textModel]).toEqual(['groq', 'openai/gpt-oss-120b']);
    expect([v.name, v.visionModel]).toEqual(['groq', 'qwen/qwen3.8-27b']);
  });

  it('Groq is first by default; AI_PROVIDER_ORDER moves a service forward and drops nothing', () => {
    setEnv({
      GROQ_API_KEY: KEYS.groq,
      GEMINI_API_KEY: KEYS.gemini,
      TOGETHER_API_KEY: KEYS.together,
    });
    expect(names('text')).toEqual(['groq', 'gemini', 'together']);
    process.env.AI_PROVIDER_ORDER = ' Together , nonsense, gemini ';
    expect(names('text')).toEqual(['together', 'gemini', 'groq']);
  });

  it('photos stay with Groq until a photo model is named for another service', () => {
    setEnv({
      GROQ_API_KEY: KEYS.groq,
      GEMINI_API_KEY: KEYS.gemini,
      TOGETHER_API_KEY: KEYS.together,
    });
    expect(names('vision')).toEqual(['groq']);
    process.env.GEMINI_VISION_MODEL = 'gemini-3.5-flash-lite';
    expect(names('vision')).toEqual(['groq', 'gemini']);
  });

  it('a model can be changed from the environment; a value that is not a model name is ignored', () => {
    setEnv({ GEMINI_API_KEY: KEYS.gemini, GEMINI_MODEL: 'gemini-3.5-flash-lite' });
    expect(ai.aiProviders('text')[0].textModel).toBe('gemini-3.5-flash-lite');
    process.env.GEMINI_MODEL = '../../v1/secrets?x=';
    expect(ai.aiProviders('text')[0].textModel).toBe('gemini-3.6-flash');
  });

  it('the custom service needs an https address of a public host, a key and a model', () => {
    const base = { AI_CUSTOM_API_KEY: KEYS.custom, AI_CUSTOM_MODEL: 'some/model' };
    setEnv({ ...base, AI_CUSTOM_BASE_URL: 'https://ai.example.com/v1/' });
    expect(ai.aiProviders('text')[0]).toMatchObject({
      name: 'custom',
      baseUrl: 'https://ai.example.com/v1',
    });
    expect(names('vision')).toEqual([]);
    for (const bad of [
      'http://ai.example.com/v1',
      'https://127.0.0.1/v1',
      'https://[::1]/v1',
      'https://169.254.169.254/latest',
      'https://localhost/v1',
      'https://render.internal/v1',
      'https://user:pass@ai.example.com/v1',
      'https://ai.example.com/v1?key=1',
      'ftp://ai.example.com',
      'not a url',
      '',
    ]) {
      setEnv({ ...base, AI_CUSTOM_BASE_URL: bad });
      expect(names('text'), bad).toEqual([]);
    }
    setEnv({ AI_CUSTOM_API_KEY: KEYS.custom, AI_CUSTOM_BASE_URL: 'https://ai.example.com/v1' });
    expect(names('text')).toEqual([]);
  });

  it('the start-up line names services and models, never a key', () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    const line = ai.describeAi();
    expect(line).toContain('groq:openai/gpt-oss-120b → gemini:gemini-3.6-flash');
    expect(line).toContain('photos: groq:qwen/qwen3.8-27b');
    expect(line).not.toMatch(ALL_KEYS);
    setEnv({});
    expect(ai.describeAi()).toBe('[ai] planner/text: none; photos: none');
  });
});

describe('what is sent', () => {
  const ask = { system: 'SYS', user: 'USER', temperature: 0.6, maxTokens: 12000 };

  it('Groq text: exactly the request the planner has always sent', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { text: '{"ok":1}' };
    expect(await ai.chatJSON(ask)).toBe('{"ok":1}');
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(calls[0].headers.Authorization).toBe(`Bearer ${KEYS.groq}`);
    expect(calls[0].body).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'USER' },
      ],
      temperature: 0.6,
      max_tokens: 12000,
      response_format: { type: 'json_object' },
    });
  });

  it('Groq photo: exactly the request photo search has always sent', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { text: '{"label":"tomato"}' };
    await ai.visionJSON({ prompt: 'P', dataUrl: 'data:image/jpeg;base64,QUJD', maxTokens: 512 });
    expect(calls[0].body).toEqual({
      model: 'qwen/qwen3.8-27b',
      reasoning_effort: 'low',
      response_format: { type: 'json_object' },
      max_completion_tokens: 512,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'P' },
            { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
          ],
        },
      ],
    });
  });

  it('Gemini: the key travels in a header, never in the address', async () => {
    setEnv({ GEMINI_API_KEY: KEYS.gemini, GEMINI_VISION_MODEL: 'gemini-3.5-flash-lite' });
    behave.gemini = { text: '{"ok":1}' };
    expect(await ai.chatJSON(ask)).toBe('{"ok":1}');
    expect(calls[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent',
    );
    expect(calls[0].url).not.toContain(KEYS.gemini);
    expect(calls[0].headers['x-goog-api-key']).toBe(KEYS.gemini);
    expect(calls[0].body).toEqual({
      systemInstruction: { parts: [{ text: 'SYS' }] },
      contents: [{ role: 'user', parts: [{ text: 'USER' }] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 12000 },
    });
    await ai.visionJSON({ prompt: 'P', dataUrl: 'data:image/png;base64,QUJD', maxTokens: 512 });
    expect(calls[1].url).toContain('/models/gemini-3.5-flash-lite:generateContent');
    expect(calls[1].body.contents[0].parts).toEqual([
      { text: 'P' },
      { inlineData: { mimeType: 'image/png', data: 'QUJD' } },
    ]);
  });

  it('Together and the custom service get a plain OpenAI-style request at their own address', async () => {
    setEnv({
      TOGETHER_API_KEY: KEYS.together,
      AI_CUSTOM_API_KEY: KEYS.custom,
      AI_CUSTOM_BASE_URL: 'https://ai.example.com/v1',
      AI_CUSTOM_MODEL: 'some/model',
      AI_CUSTOM_VISION_MODEL: 'some/vision',
    });
    behave.together = { status: 500, text: 'down' };
    behave.custom = { text: '{"ok":1}' };
    await ai.chatJSON(ask);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.together.xyz/v1/chat/completions',
      'https://ai.example.com/v1/chat/completions',
    ]);
    expect(calls[1].headers.Authorization).toBe(`Bearer ${KEYS.custom}`);
    expect(calls[1].body.model).toBe('some/model');
    calls.length = 0;
    await ai.visionJSON({ prompt: 'P', dataUrl: 'data:image/jpeg;base64,QUJD', maxTokens: 512 });
    expect(called()).toEqual(['custom']); // Together has no photo model here
    expect(calls[0].body).toMatchObject({ model: 'some/vision', max_tokens: 512 });
    expect(calls[0].body).not.toHaveProperty('reasoning_effort');
  });
});

describe('when the next service takes over', () => {
  const ask = { system: 'S', user: 'U', temperature: 0.1, maxTokens: 100 };
  const both = () => setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });

  for (const status of [429, 413, 500, 503, 401])
    it(`after a ${status}`, async () => {
      both();
      behave.groq = { status, text: 'rate_limit_exceeded' };
      behave.gemini = { text: '{"from":"gemini"}' };
      expect(await ai.chatJSON(ask)).toBe('{"from":"gemini"}');
      expect(called()).toEqual(['groq', 'gemini']);
    });

  it('when the first cannot be reached at all', async () => {
    both();
    behave.groq = () => {
      throw new TypeError('fetch failed');
    };
    behave.gemini = { text: '{"from":"gemini"}' };
    expect(await ai.chatJSON(ask)).toBe('{"from":"gemini"}');
  });

  it('when the first sends a reply that is not JSON at all', async () => {
    both();
    behave.groq = { raw: '<html>gateway' };
    behave.gemini = { text: '{"from":"gemini"}' };
    expect(await ai.chatJSON(ask)).toBe('{"from":"gemini"}');
  });

  it('when the caller cannot read the first answer', async () => {
    both();
    behave.groq = { text: 'Sorry, here is your plan: {' };
    behave.gemini = { text: '{"from":"gemini"}' };
    const out = await ai.chatJSON(ask, { accept: (t) => JSON.parse(t) });
    expect(out).toEqual({ from: 'gemini' });
    expect(called()).toEqual(['groq', 'gemini']);
  });

  it('when the first is too slow', async () => {
    both();
    process.env.AI_ATTEMPT_TIMEOUT_MS = '5000';
    vi.useFakeTimers();
    behave.groq = (init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        }),
      );
    behave.gemini = { text: '{"from":"gemini"}' };
    const p = ai.chatJSON(ask);
    await vi.advanceTimersByTimeAsync(5001);
    expect(await p).toBe('{"from":"gemini"}');
    expect(logs.join('\n')).toContain('[ai] groq did not answer (too slow); trying gemini');
  });

  it('the first that answers is the only one called', async () => {
    both();
    behave.groq = { text: '{"from":"groq"}' };
    expect(await ai.chatJSON(ask)).toBe('{"from":"groq"}');
    expect(called()).toEqual(['groq']);
  });

  it('when every service fails, the last failure comes back with its status', async () => {
    both();
    behave.groq = { status: 429, text: 'rate_limit_exceeded' };
    behave.gemini = { status: 500, text: 'boom' };
    await expect(ai.chatJSON(ask)).rejects.toMatchObject({ status: 500, provider: 'gemini' });
  });

  it('a request the caller cancelled stops the chain: no second service is tried', async () => {
    both();
    const ac = new AbortController();
    behave.groq = (init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
        ac.abort();
      });
    behave.gemini = { text: '{"from":"gemini"}' };
    await expect(ai.chatJSON(ask, { signal: ac.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(called()).toEqual(['groq']);
  });

  it('a lone service gets no extra time limit of its own', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    behave.groq = { text: '{"ok":1}' };
    await ai.chatJSON(ask);
    expect(timers).not.toHaveBeenCalled();
  });
});

describe('a key never leaves the server', () => {
  it('a service that echoes the key in its error does not get it into the error or the log', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    behave.groq = { status: 401, text: `Invalid API Key: ${KEYS.groq}` };
    behave.gemini = {
      status: 400,
      text: `bad key ${KEYS.gemini}, Authorization: Bearer ${KEYS.gemini}`,
    };
    const err = await ai
      .chatJSON({ system: 'S', user: 'U', temperature: 0, maxTokens: 10 })
      .catch((e) => e);
    expect(err.message).toContain('gemini 400');
    expect(`${err.message} ${err.stack}`).not.toMatch(ALL_KEYS);
    expect(logs.join('\n')).not.toMatch(ALL_KEYS);
    expect(ai.scrub(`x ${KEYS.groq} y Bearer abcdefghijkl`)).toBe('x [key] y Bearer [key]');
  });

  it('the request body carries no key (it is only ever in a header)', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    behave.groq = { status: 500 };
    behave.gemini = { text: '{}' };
    await ai.chatJSON({ system: 'S', user: 'U', temperature: 0, maxTokens: 10 });
    for (const c of calls) expect(JSON.stringify(c.body) + c.url).not.toMatch(ALL_KEYS);
  });
});

describe('the planner (/ai/plan)', () => {
  it('Groq over its allowance, Gemini answers: a plan, checked by the server, one daily unit', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    const cat = (await request(app).get('/api/v1/catalog')).body;
    const real = cat.products[0].id;
    behave.groq = { status: 429, text: 'rate_limit_exceeded' };
    behave.gemini = {
      text: JSON.stringify({
        title: 'Dinner',
        summary: 's',
        price: 1,
        days: [
          {
            day: 1,
            meals: [
              {
                slot: 'dinner',
                name: 'Soup',
                items: [
                  { productId: real, grams: 999999 },
                  { productId: 'p_invented', grams: 100 },
                ],
                steps: ['cook'],
                prepMinutes: 10,
              },
            ],
          },
        ],
        cautions: [],
      }),
    };
    const before = dailyUsage().ai.used;
    const r = await plan();
    expect(r.status).toBe(200);
    expect(called()).toEqual(['groq', 'gemini']);
    expect(dailyUsage().ai.used - before).toBe(1);
    // sanitisePlan ran on the second service's answer: invented id dropped, grams clamped, extra key gone.
    expect(r.body.plan.days[0].meals[0].items).toEqual([{ productId: real, grams: 2000 }]);
    expect(r.body.plan).not.toHaveProperty('price');
    // The same prompt went to both, and neither saw a price, a phone number or a key.
    expect(calls[1].body.contents[0].parts[0].text).toBe(calls[0].body.messages[1].content);
    for (const c of calls) expect(JSON.stringify(c.body)).not.toMatch(/₹|"price"|cus_|fake-/);
  });

  it('Groq alone and over its allowance: 503 AI_BUSY, as before', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { status: 429, text: 'rate_limit_exceeded' };
    const r = await plan();
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('AI_BUSY');
  });

  it('Groq alone with a server error: 502 with the status and nothing of the reply', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { status: 500, text: `internal secret detail ${KEYS.groq}` };
    const r = await plan();
    expect(r.status).toBe(502);
    expect(r.body.error).toEqual({ code: 'AI_UPSTREAM', message: 'Planner upstream error (500).' });
  });

  it('every service failing: an honest error, with no key, no service reply and one daily unit', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    behave.groq = { status: 429, text: `rate_limit_exceeded for ${KEYS.groq}` };
    behave.gemini = { status: 500, text: `quota project 12345 ${KEYS.gemini}` };
    const before = dailyUsage().ai.used;
    const r = await plan();
    expect(r.status).toBe(502);
    expect(r.body.error.code).toBe('AI_UPSTREAM');
    const out = JSON.stringify(r.body);
    expect(out).not.toMatch(ALL_KEYS);
    expect(out).not.toMatch(/quota project|rate_limit/);
    expect(logs.join('\n')).not.toMatch(ALL_KEYS);
    expect(dailyUsage().ai.used - before).toBe(1);
  });

  it('an unreadable plan from the first service sends the request to the second', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    behave.groq = { text: 'I could not make a plan today.' };
    behave.gemini = { text: '{"title":"T","summary":"","days":[],"cautions":[]}' };
    const r = await plan();
    expect(r.status).toBe(200);
    expect(r.body.plan.title).toBe('T');
  });

  it('no key at all: 501, without naming a setting to the person holding the phone', async () => {
    const headers = await signIn({ staff: true });
    const before = dailyUsage().ai.used;
    const r = await plan(headers);
    expect(r.status).toBe(501);
    expect(JSON.stringify(r.body)).not.toMatch(/GROQ|GEMINI|API_KEY/i);
    expect(dailyUsage().ai.used).toBe(before);
    expect(calls).toHaveLength(0);
  });

  it('a second key alone is enough (Groq not set)', async () => {
    setEnv({ GEMINI_API_KEY: KEYS.gemini });
    behave.gemini = { text: '{"title":"G","summary":"","days":[],"cautions":[]}' };
    const r = await plan();
    expect(r.status).toBe(200);
    expect(called()).toEqual(['gemini']);
  });

  it('nothing in the request can choose the service, the address or the model', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { text: '{"title":"T","summary":"","days":[],"cautions":[]}' };
    const r = await request(app)
      .post('/api/v1/ai/plan')
      .set(await signIn({ staff: true }))
      .send({
        horizon: 'day',
        provider: 'custom',
        baseUrl: 'https://evil.example.net/v1',
        model: 'evil/model',
        apiKey: 'attacker',
      });
    expect([200, 422]).toContain(r.status);
    for (const c of calls) {
      expect(c.url).toBe('https://api.groq.com/openai/v1/chat/completions');
      expect(c.body.model).toBe('openai/gpt-oss-120b');
      expect(c.headers.Authorization).toBe(`Bearer ${KEYS.groq}`);
    }
  });
});

describe('photos (/ai/identify)', () => {
  it('a second key without a photo model never sees a photo', async () => {
    setEnv({
      GROQ_API_KEY: KEYS.groq,
      GEMINI_API_KEY: KEYS.gemini,
      TOGETHER_API_KEY: KEYS.together,
    });
    behave.groq = { status: 500, text: 'down' };
    const r = await identify();
    expect(r.status).toBe(502);
    expect(called()).toEqual(['groq']);
  });

  it('with a photo model named, the second service answers and the catalogue still decides', async () => {
    setEnv({
      GROQ_API_KEY: KEYS.groq,
      GEMINI_API_KEY: KEYS.gemini,
      GEMINI_VISION_MODEL: 'gemini-3.5-flash-lite',
    });
    behave.groq = { status: 429, text: 'rate_limit_exceeded' };
    behave.gemini = {
      text: '{"label":"zzzz-no-such-thing","productId":"p_invented","confidence":1}',
    };
    const before = dailyUsage().ai.used;
    const r = await identify();
    expect(r.status).toBe(200);
    expect(called()).toEqual(['groq', 'gemini']);
    expect(r.body.product).toBeNull(); // an invented id is never trusted
    expect(dailyUsage().ai.used - before).toBe(1);
  });

  it('every photo service over its allowance: 503 AI_BUSY', async () => {
    setEnv({
      GROQ_API_KEY: KEYS.groq,
      GEMINI_API_KEY: KEYS.gemini,
      GEMINI_VISION_MODEL: 'gemini-3.5-flash-lite',
    });
    behave.groq = { status: 429, text: 'rate_limit_exceeded' };
    behave.gemini = { status: 429, text: 'RESOURCE_EXHAUSTED' };
    const r = await identify();
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('AI_BUSY');
  });

  it('an empty answer from the only service is "nothing recognised", as before', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { text: '{}' };
    const r = await identify();
    expect(r.status).toBe(200);
    expect(r.body.product).toBeNull();
  });

  it('only a text key set: photo search says it is not available, and calls nobody', async () => {
    setEnv({ GEMINI_API_KEY: KEYS.gemini });
    const r = await identify();
    expect(r.status).toBe(501);
    expect(JSON.stringify(r.body)).not.toMatch(/GROQ|GEMINI|API_KEY/i);
    expect(calls).toHaveLength(0);
  });
});

describe('Hindi and Telugu name suggestions', () => {
  it('fall to the second service, and still keep only names in the right script', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    behave.groq = { status: 503, text: 'over capacity' };
    behave.gemini = { text: JSON.stringify({ hi: ['पालक', 'Spinach'], te: ['పాలకూర'] }) };
    const out = await suggestProductNames({ name: 'Spinach' });
    expect(out).toEqual({ hi: ['पालक'], te: ['పాలకూర'] });
    expect(called()).toEqual(['groq', 'gemini']);
    expect(calls[0].body).toMatchObject({
      model: 'openai/gpt-oss-120b',
      temperature: 0.1,
      max_tokens: 4000,
    });
  });

  it('every service failing gives the same plain error as before', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { status: 500, text: 'x' };
    await expect(suggestProductNames({ name: 'Spinach' })).rejects.toMatchObject({
      status: 502,
      code: 'AI_UPSTREAM',
      message: 'Suggestion service error (500).',
    });
    behave.groq = () => {
      throw new TypeError('fetch failed');
    };
    await expect(suggestProductNames({ name: 'Spinach' })).rejects.toMatchObject({
      message: 'Could not reach the suggestion service.',
    });
  });

  it('no key: 501', async () => {
    await expect(suggestProductNames({ name: 'Spinach' })).rejects.toMatchObject({ status: 501 });
  });
});

describe('every call is recorded for the admin AI usage page (14 Dec 2026)', () => {
  const ask = { system: 'S', user: 'U', temperature: 0.1, maxTokens: 100 };
  let usage;
  beforeEach(async () => {
    usage = await import('../src/lib/ai-usage.js');
    usage.__resetAiUsage();
  });
  const events = () => usage.eventsBetween('2000-01-01', '2999-12-31').events;

  it('a failed service, the next one answering, the time and the tokens', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq, GEMINI_API_KEY: KEYS.gemini });
    behave.groq = { status: 429, text: 'rate_limit_exceeded' };
    behave.gemini = {
      raw: JSON.stringify({
        ...geminiReply('{"ok":1}'),
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 10 },
      }),
    };
    await usage.withAi('planner', { customerId: 'c_test' }, () => ai.chatJSON(ask));
    const [g, m] = events();
    expect(g).toMatchObject({
      f: 'planner',
      e: 'groq',
      k: 'text',
      ok: false,
      st: '429',
      c: 'c_test',
    });
    expect(g.win).toBeUndefined();
    expect(m).toMatchObject({ e: 'gemini', ok: true, win: true, ti: 120, to: 40 });
    expect(m.r).toBe(g.r); // one customer request, two calls
    expect(m.m).toBeTruthy();
  });

  it("Groq's own tokens and its allowance headers are kept; never the key", async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = () => ({
      ok: true,
      status: 200,
      headers: new Headers({
        'x-ratelimit-limit-requests': '1000',
        'x-ratelimit-remaining-requests': '998',
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '7000',
      }),
      json: async () => ({
        ...openaiReply('{"ok":1}'),
        usage: { prompt_tokens: 50, completion_tokens: 9 },
      }),
      text: async () => '',
    });
    await usage.withAi('names', null, () => ai.chatJSON(ask));
    expect(events()[0]).toMatchObject({ e: 'groq', f: 'names', ti: 50, to: 9, ok: true });
    expect(events()[0].c).toBeUndefined();
    expect(usage.latestLimits()).toMatchObject({
      provider: 'groq',
      requestsPerDay: 1000,
      requestsLeft: 998,
    });
    expect(JSON.stringify(events())).not.toMatch(ALL_KEYS);
  });

  it('a reply that cannot be used is recorded as failed, with the reason', async () => {
    setEnv({ GROQ_API_KEY: KEYS.groq });
    behave.groq = { text: 'not json' };
    await expect(
      ai.chatJSON(ask, {
        accept: (t) => {
          JSON.parse(t);
        },
      }),
    ).rejects.toBeTruthy();
    expect(events()[0]).toMatchObject({ ok: false, st: 'unusable reply' });
  });
});
