/**
 * Which AI services the server may call, and in what order (8 Dec 2026).
 *
 * Until now every AI call named Groq in its own file, and only the meal planner knew a second
 * service. When Groq was out of allowance, photo search, meal photos and name suggestions simply
 * failed. This file is the one place that knows the services:
 *
 *   groq      GROQ_API_KEY       text + photos   (what the app has always used)
 *   gemini    GEMINI_API_KEY     text; photos only if GEMINI_VISION_MODEL is set
 *   together  TOGETHER_API_KEY   text; photos only if TOGETHER_VISION_MODEL is set
 *   custom    AI_CUSTOM_*        any service that speaks the OpenAI chat format
 *
 * Photos: a customer's photograph goes to Groq and to nobody else unless a photo model is named
 * for another service. That is deliberate. The privacy policy and the AI notice (apps/admin
 * Privacy.jsx, AINotice.jsx) and the meal photo consent text in the app name Groq as the service
 * that sees photos; name a second one there BEFORE setting a *_VISION_MODEL for it.
 *
 * A call goes to the first service that has a key. If that one errors, is rate limited, takes too
 * long or sends something unreadable, the next one is tried, so the customer still gets an answer.
 * AI_PROVIDER_ORDER changes the order (for example "gemini,groq"); a service left out of it is
 * still used, after the ones named.
 *
 * Rules this file keeps:
 *   - Keys and addresses come from the server's environment and nowhere else. Nothing in a request
 *     can choose the service, the address or the model.
 *   - The custom address must be https and a public host name.
 *   - A key never goes into a URL, a log line or an error message (see scrub()).
 *   - Callers get the model's text back. Checking it (sanitisePlan, the catalogue, the nutrient
 *     table) stays with the caller and runs on every service's answer alike.
 */
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { noteLimits, recordAi } from './ai-usage.js';

export const GROQ_TEXT_MODEL = 'openai/gpt-oss-120b';
/** Groq's vision model. Verified against console.groq.com/docs/models on 2026-10-07. */
export const GROQ_VISION_MODEL = 'qwen/qwen3.8-27b';
export const GEMINI_TEXT_MODEL = 'gemini-3.6-flash';
export const TOGETHER_TEXT_MODEL = 'openai/gpt-oss-120b';

const DEFAULT_ORDER = ['groq', 'gemini', 'together', 'custom'];
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/;
const GEMINI_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

const warned = new Set();
function warnOnce(msg) {
  if (warned.has(msg)) return;
  warned.add(msg);
  console.warn(msg);
}

const val = (env, name) => String(env[name] ?? '').trim();

/** A model name from the environment, or the built-in one when it is unset or not a model name. */
function modelFrom(env, name, fallback, pattern = MODEL_ID) {
  const v = val(env, name);
  if (!v) return fallback;
  if (pattern.test(v)) return v;
  warnOnce(`[ai] ${name} is not a valid model name; using the default instead`);
  return fallback;
}

/**
 * The custom service's address, or null if it is not one we will call: https only, a public host
 * name (no IP address, no localhost or internal name), no sign-in details and no query string.
 * @param {string} raw
 * @returns {string|null}
 */
export function safeBaseUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) return null;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host.includes('.') || isIP(host)) return null;
    if (/(^|\.)(localhost|local|internal|lan|home|corp)$/.test(host)) return null;
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * True if an IP literal is loopback, private, link-local, CGNAT or IPv6 ULA/link-local — i.e. an
 * address a public service should never resolve to. Used to stop DNS rebinding (SSRF): safeBaseUrl
 * checks the host name at config time, but a name can later resolve to an internal IP, so the actual
 * resolved address is re-checked at call time (assertPublicHost) before we POST to a custom service.
 * @param {string} ip
 */
export function isPrivateIp(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    return false;
  }
  if (v === 6) {
    const s = ip.toLowerCase().replace(/^\[|\]$/g, '');
    if (s === '::1' || s === '::') return true;
    if (s.startsWith('fe80') || s.startsWith('fc') || s.startsWith('fd')) return true; // link-local, ULA
    if (s.startsWith('::ffff:')) return isPrivateIp(s.slice(7)); // IPv4-mapped
    return false;
  }
  return true; // not a parseable IP → treat as unsafe
}

/**
 * Throw if the URL's host resolves to an internal address. Called at request time (not config time)
 * so a host that passed safeBaseUrl but now points at an internal IP — DNS rebinding — is refused
 * before we POST. It blocks only a *positive* resolution to a private IP: if the name can't be
 * resolved at all (no network, NXDOMAIN), it lets the fetch proceed and fail on its own, so this
 * never blocks a legitimate call in a network-less test/CI run. An IP literal is checked directly.
 * @param {string} url
 */
export async function assertPublicHost(url) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error('non-public address');
    return;
  }
  let addrs;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    return; // can't resolve — the fetch below will fail on its own; nothing internal to block
  }
  for (const { address } of addrs) if (isPrivateIp(address)) throw new Error('non-public address');
}

function configured(env) {
  /** @type {Record<string, any>} */
  const all = {};

  const groq = val(env, 'GROQ_API_KEY');
  if (groq)
    all.groq = {
      name: 'groq',
      style: 'groq',
      key: groq,
      baseUrl: 'https://api.groq.com/openai/v1',
      textModel: modelFrom(env, 'GROQ_MODEL', GROQ_TEXT_MODEL),
      visionModel: modelFrom(env, 'GROQ_VISION_MODEL', GROQ_VISION_MODEL),
    };

  const gemini = val(env, 'GEMINI_API_KEY');
  if (gemini) {
    const textModel = modelFrom(env, 'GEMINI_MODEL', GEMINI_TEXT_MODEL, GEMINI_MODEL_ID);
    all.gemini = {
      name: 'gemini',
      style: 'gemini',
      key: gemini,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      textModel,
      // Photos go to Gemini only when a photo model is named. See "Photos" at the top of this file.
      visionModel: modelFrom(env, 'GEMINI_VISION_MODEL', null, GEMINI_MODEL_ID),
    };
  }

  const together = val(env, 'TOGETHER_API_KEY');
  if (together)
    all.together = {
      name: 'together',
      style: 'openai',
      key: together,
      baseUrl: 'https://api.together.xyz/v1',
      textModel: modelFrom(env, 'TOGETHER_MODEL', TOGETHER_TEXT_MODEL),
      // The text model does not read images; photos need a model named here.
      visionModel: modelFrom(env, 'TOGETHER_VISION_MODEL', null),
    };

  const custom = val(env, 'AI_CUSTOM_API_KEY');
  if (custom) {
    const baseUrl = safeBaseUrl(val(env, 'AI_CUSTOM_BASE_URL'));
    const textModel = modelFrom(env, 'AI_CUSTOM_MODEL', null);
    const visionModel = modelFrom(env, 'AI_CUSTOM_VISION_MODEL', null);
    if (!baseUrl)
      warnOnce(
        '[ai] AI_CUSTOM_BASE_URL must be an https address of a public host; custom AI is off',
      );
    else if (!textModel && !visionModel)
      warnOnce('[ai] AI_CUSTOM_MODEL or AI_CUSTOM_VISION_MODEL is needed; custom AI is off');
    else
      all.custom = {
        name: 'custom',
        style: 'openai',
        key: custom,
        baseUrl,
        textModel,
        visionModel,
      };
  }
  return all;
}

/**
 * The services to try for one kind of call, first choice first.
 * @param {'text'|'vision'} kind
 * @param {Record<string, string|undefined>} [env]
 */
export function aiProviders(kind, env = process.env) {
  const all = configured(env);
  const asked = val(env, 'AI_PROVIDER_ORDER')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter((s) => DEFAULT_ORDER.includes(s));
  const order = [...new Set([...asked, ...DEFAULT_ORDER])];
  return order
    .map((name) => all[name])
    .filter(Boolean)
    .filter((p) => (kind === 'vision' ? p.visionModel : p.textModel));
}

/** Is any service set up for this kind of call? */
export const aiReady = (kind, env = process.env) => aiProviders(kind, env).length > 0;

/** One line for the start-up log: names and models, never keys. */
export function describeAi(env = process.env) {
  const line = (kind) =>
    aiProviders(kind, env)
      .map((p) => `${p.name}:${kind === 'vision' ? p.visionModel : p.textModel}`)
      .join(' → ') || 'none';
  return `[ai] planner/text: ${line('text')}; photos: ${line('vision')}`;
}

/** Take every configured key (and anything that looks like a bearer token) out of a string. */
export function scrub(text, env = process.env) {
  let out = String(text ?? '');
  for (const name of ['GROQ_API_KEY', 'GEMINI_API_KEY', 'TOGETHER_API_KEY', 'AI_CUSTOM_API_KEY']) {
    const key = val(env, name);
    if (key.length >= 6) out = out.split(key).join('[key]');
  }
  return out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [key]');
}

/** A failed call to one service. `status` is the HTTP status, or 0 when there was no reply. */
function providerError(p, status, detail) {
  const e = /** @type {Error & { status?: number, provider?: string }} */ (
    new Error(scrub(`${p.name} ${status || 'no reply'}: ${String(detail || '').slice(0, 300)}`))
  );
  e.status = status;
  e.provider = p.name;
  return e;
}

async function postJSON(p, url, headers, body, signal) {
  let r;
  const t0 = Date.now();
  // Custom is the only service whose address comes from env; re-check its resolved IP here (not just
  // its host name at config time) so DNS rebinding can't point it at an internal address. The built-in
  // services (groq/gemini/together) have fixed, trusted hosts, so they skip the lookup.
  if (p.name === 'custom') {
    try {
      await assertPublicHost(url);
    } catch {
      throw providerError(p, 0, 'address resolved to a non-public host');
    }
  }
  try {
    r = await fetch(url, { method: 'POST', headers, signal, body: JSON.stringify(body) });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw providerError(p, 0, 'could not reach the service');
  }
  noteLimits(p.name, r.headers);
  if (!r.ok) throw providerError(p, r.status, await r.text().catch(() => ''));
  try {
    const data = await r.json();
    // Tokens used, for the admin's AI usage page. OpenAI-style and Gemini replies name them differently.
    const u = data?.usage || {};
    const g = data?.usageMetadata || {};
    lastUsage.set(signal, {
      ti: u.prompt_tokens ?? g.promptTokenCount ?? 0,
      to: u.completion_tokens ?? (g.candidatesTokenCount || 0) + (g.thoughtsTokenCount || 0),
      ms: Date.now() - t0,
    });
    return data;
  } catch {
    throw providerError(p, r.status, 'unreadable reply');
  }
}

/** Token counts of the last reply, per call (keyed by the call's own abort signal). */
const lastUsage = new WeakMap();

const bearer = (p) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` });
// The key travels in a header, not in the address: an address ends up in logs and error reports.
const googleKey = (p) => ({ 'Content-Type': 'application/json', 'x-goog-api-key': p.key });
const geminiUrl = (p, model) => `${p.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
const geminiText = (data) =>
  (data?.candidates?.[0]?.content?.parts || []).map((x) => x?.text || '').join('') || '{}';

async function textCall(p, { system, user, temperature, maxTokens }, signal) {
  if (p.style === 'gemini') {
    // Temperature is left at the model's own setting, as the planner has always done with Gemini.
    const data = await postJSON(
      p,
      geminiUrl(p, p.textModel),
      googleKey(p),
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: maxTokens },
      },
      signal,
    );
    return geminiText(data);
  }
  const data = await postJSON(
    p,
    `${p.baseUrl}/chat/completions`,
    bearer(p),
    {
      model: p.textModel,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
    },
    signal,
  );
  return data?.choices?.[0]?.message?.content || '{}';
}

/** "data:image/jpeg;base64,AAAA" → its two halves. */
function splitDataUrl(dataUrl) {
  const m = /^data:([a-z0-9.+/-]+);base64,(.*)$/is.exec(String(dataUrl || ''));
  return m ? { mimeType: m[1], data: m[2] } : { mimeType: 'image/jpeg', data: '' };
}

async function visionCall(p, { prompt, dataUrl, maxTokens }, signal) {
  if (p.style === 'gemini') {
    const data = await postJSON(
      p,
      geminiUrl(p, p.visionModel),
      googleKey(p),
      {
        contents: [
          { role: 'user', parts: [{ text: prompt }, { inlineData: splitDataUrl(dataUrl) }] },
        ],
        // Room for the model's own thinking as well as the answer; only tokens used are billed.
        generationConfig: {
          responseMimeType: 'application/json',
          maxOutputTokens: Math.max(maxTokens, 4096),
        },
      },
      signal,
    );
    return geminiText(data);
  }
  const messages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    },
  ];
  const body =
    p.style === 'groq'
      ? {
          model: p.visionModel,
          // Thinking is turned down deliberately: this is recognition, not reasoning, and a
          // reasoning model left at full effort spends most of the bill, and most of the wait, on
          // tokens nobody reads.
          reasoning_effort: 'low',
          response_format: { type: 'json_object' },
          // The budget has to cover the reasoning model's thinking AND the JSON it then emits. 512
          // is enough for identify's one-line reply; a meal's items[] array needs more, or the
          // model spends the whole budget thinking and returns an empty body (Groq then 400s with
          // json_validate_failed).
          max_completion_tokens: maxTokens,
          messages,
        }
      : {
          model: p.visionModel,
          response_format: { type: 'json_object' },
          max_tokens: maxTokens,
          messages,
        };
  const data = await postJSON(p, `${p.baseUrl}/chat/completions`, bearer(p), body, signal);
  return data?.choices?.[0]?.message?.content || '{}';
}

function aborted() {
  const e = new Error('The request was cancelled.');
  e.name = 'AbortError';
  return e;
}

/** How long one service gets before the next is tried. Only used when there IS a next one. */
function attemptMs(kind, env = process.env) {
  if (kind === 'vision') return 12000; // the routes give a photo 20 s in all
  const v = Number(env.AI_ATTEMPT_TIMEOUT_MS);
  return Number.isFinite(v) && v >= 5000 ? v : 60000;
}

/**
 * Try each service in turn until one gives an answer the caller accepts.
 *
 * `accept(text)` checks the answer and returns what the caller wants; if it throws, the next
 * service is tried. With `lenient`, an answer that was refused is still handed back when no service
 * did better, for callers whose own parsing copes with a poor reply.
 * @param {'text'|'vision'} kind
 * @param {(p: any, signal: AbortSignal) => Promise<string>} call
 * @param {{ signal?: AbortSignal, accept?: (text: string) => any, lenient?: boolean }} [opts]
 */
async function runChain(kind, call, opts = {}) {
  const { signal, accept, lenient } = opts;
  const list = aiProviders(kind);
  if (!list.length) {
    const e = /** @type {Error & { code?: string }} */ (new Error('no AI service is set up'));
    e.code = 'AI_NOT_CONFIGURED';
    throw e;
  }
  let lastErr;
  /** @type {{ text: string } | undefined} */
  let refused;
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    const next = list[i + 1];
    if (signal?.aborted) throw aborted();
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    let slow = false;
    const t0 = Date.now();
    const model = kind === 'vision' ? p.visionModel : p.textModel;
    let logged = false;
    const log = (ok, extra = {}) => {
      logged = true;
      const u = lastUsage.get(ac.signal) || {};
      recordAi({
        e: p.name,
        m: model,
        k: kind,
        ms: Date.now() - t0,
        ok,
        ti: u.ti,
        to: u.to,
        ...extra,
      });
    };
    const timer = next
      ? setTimeout(() => {
          slow = true;
          ac.abort();
        }, attemptMs(kind))
      : null;
    try {
      const text = await call(p, ac.signal);
      if (!accept) {
        log(true, { win: true });
        return text;
      }
      try {
        const out = accept(text);
        log(true, { win: true });
        return out;
      } catch (e) {
        refused = { text };
        log(false, { st: 'unusable reply' });
        throw e;
      }
    } catch (e) {
      if (!logged)
        log(false, { st: slow ? 'too slow' : e?.status || e?.code || e?.name || 'error' });
      if (signal?.aborted) throw e?.name === 'AbortError' ? e : aborted();
      lastErr = slow ? providerError(p, 0, 'took too long') : e;
      if (next)
        console.warn(
          `[ai] ${p.name} did not answer (${slow ? 'too slow' : lastErr?.status || lastErr?.code || 'error'}); trying ${next.name}`,
        );
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  const poor = /** @type {{ text: string } | undefined} */ (refused);
  if (lenient && poor) return poor.text;
  throw lastErr;
}

/**
 * Ask for JSON from a text model. Returns what `accept` returns (the raw text without one).
 * @param {{ system: string, user: string, temperature: number, maxTokens: number }} ask
 * @param {{ signal?: AbortSignal, accept?: (text: string) => any }} [opts]
 */
export const chatJSON = (ask, opts) =>
  runChain('text', (p, signal) => textCall(p, ask, signal), opts);

/**
 * Ask a vision model about one photograph. Returns the model's text.
 * @param {{ prompt: string, dataUrl: string, maxTokens: number }} ask
 * @param {{ signal?: AbortSignal, accept?: (text: string) => any, lenient?: boolean }} [opts]
 */
export const visionJSON = (ask, opts) =>
  runChain('vision', (p, signal) => visionCall(p, ask, signal), opts);

/**
 * Did the service refuse because of its usage limits rather than fail? (21 Nov 2026)
 *
 * On Groq's free plan a vision model allows about 8,000 tokens a minute, and one photo costs roughly
 * 3,000–4,000, so two searches close together, or a busy evening, get 429 (too many requests) or
 * 413 (request larger than the minute's allowance). That is "busy, try again shortly", not "your
 * photo is broken", and the customer should be told so.
 */
export function isRateLimited(e) {
  const s = e?.status;
  return s === 429 || s === 413 || /rate_limit/i.test(String(e?.message || ''));
}
