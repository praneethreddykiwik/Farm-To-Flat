/**
 * AI diet planner passthrough (contract, authenticated). Builds a system prompt from the live
 * catalog, calls Groq (openai/gpt-oss-120b) or Gemini (gemini-3.6-flash) with the SERVER-side key,
 * and returns the model JSON after a server-side shape check (sanitisePlan) — the app still validates
 * it against the catalog and computes every calorie itself. Owner: Vivek. In dev the app calls providers directly with EXPO_PUBLIC keys;
 * this server route is the production path and stays behind the in-memory per-IP rate limiter below
 * (planLimiter) — the upstream models cost real money, so /plan is capped per caller.
 *
 * With no server key configured it returns 501 (honest) rather than pretending — set GROQ_API_KEY
 * or GEMINI_API_KEY in apps/api env to enable it.
 */
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, fail } from '../http.js';
import { clientIp, ipBucket } from '../lib/edge.js';
import { takeDaily } from '../lib/spend-cap.js';
import { shrinkForVision, toDataUrl } from '../lib/vision-image.js';
import { assertRealImage } from '../lib/storage.js';
import { validateBody } from '../validate.js';
import { listCategories, listProducts } from '../store.js';
import {
  callVision,
  isRateLimited,
  parseReply,
  resolve,
  systemPrompt as visionPrompt,
} from '../lib/identify.js';
import { getCustomer } from '../customer-store.js';
import { findStaffByMobile } from '../access-store.js';
import { hasAi } from '../lib/roles.js';
import { productPublic } from '../serialize.js';

export const aiRouter = Router();

/**
 * Hard access gate for the AI planner. The route already runs behind requireAuth (any signed-in
 * number), but the planner is for AI-enabled staff (super admin) only — a normal customer must never
 * reach it, even by deep-linking the screen or crafting the request by hand. We resolve the caller's
 * number to a staff record and require AI access; everyone else gets 403. This is the real boundary —
 * the hidden tab on the client is only cosmetic.
 */
function requireAiAccess(req, _res, next) {
  const cust = getCustomer(req.customerId);
  const staff = cust && findStaffByMobile(cust.mobile);
  if (!staff || !hasAi(staff.role, staff.aiAccess))
    return next(fail(403, 'FORBIDDEN', 'The AI planner is not available on this account.'));
  next();
}

/**
 * Strict in-memory per-IP rate limiter for /plan. express-rate-limit is not a dependency here, so we
 * keep a tiny sliding window of recent request timestamps per client IP — no new dependency, single
 * process. Allows RATE_MAX requests per RATE_WINDOW_MS; the (RATE_MAX+1)th within the window gets 429.
 *
 * The address comes from clientIp, not `req.ip`. Behind Cloudflare `req.ip` is a Cloudflare edge
 * address, which would collapse every customer in the country into one bucket: the limit becomes a
 * global cap for the whole user base, and whoever asks first spends it.
 */
const RATE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_MAX = 10; // requests per window per IP
const planHits = new Map(); // bucket key -> number[] (ms timestamps within the window)

function planLimiter(req, _res, next) {
  // Keyed per network AND per account, like identifyLimiter (security pentest 21 Nov 2026): an
  // IP-only key let one staff token rotating addresses call the paid model without limit.
  const now = Date.now();
  const keys = [`ip:${ipBucket(clientIp(req))}`, `c:${req.customerId || 'anon'}`];
  const recents = keys.map((k) => (planHits.get(k) || []).filter((t) => now - t < RATE_WINDOW_MS));
  if (recents.some((r) => r.length >= RATE_MAX)) {
    keys.forEach((k, i) => planHits.set(k, recents[i]));
    return next(
      fail(429, 'RATE_LIMITED', 'Too many planner requests. Please try again in a few minutes.'),
    );
  }
  // The shared daily AI unit is NOT spent here: it is taken in the handler, after access, body
  // validation and the key check, so a refused request costs the shared allowance nothing.
  keys.forEach((k, i) => planHits.set(k, [...recents[i], now]));
  // Opportunistic cleanup so the map does not grow unbounded across many IPs.
  if (planHits.size > 5000) {
    for (const [k, v] of planHits) {
      const live = v.filter((t) => now - t < RATE_WINDOW_MS);
      if (live.length === 0) planHits.delete(k);
      else planHits.set(k, live);
    }
  }
  next();
}

const PlanBody = z.object({
  profile: z.record(z.string(), z.any()).optional(),
  request: z.string().max(2000).optional(),
  horizon: z.enum(['meal', 'day', 'week', 'month']).default('day'),
  // The reading language the plan's prose should come back in. Unknown/absent → English.
  lang: z.enum(['en', 'hi', 'te']).optional(),
});

// Only the human-readable values are translated; keys, slot names and productIds stay English so the
// app can still resolve each id to its (already translated) catalog name.
const LANG_NAME = { hi: 'Hindi (in Devanagari script)', te: 'Telugu (in Telugu script)' };
function languageClause(lang) {
  const name = LANG_NAME[lang];
  if (!name) return '';
  return `Write every human-readable value — "title", "summary", each meal "name", every "steps" line and every "cautions" line — in ${name}. Keep the JSON keys, the "slot" values (breakfast/lunch/snack/dinner) and every "productId" EXACTLY as given in English. Never translate product ids.`;
}

// The app only needs a compact rotation from the model: one day for meal/day, seven for week, and a
// seven-day rotation for month (the app tiles it to 30 itself — see normalisePlan in the client's
// src/lib/ai.js). Capping the day count is what keeps the JSON small enough not to truncate, which is
// exactly why "This week" / "A month" used to fail while "Today" worked.
const TEMPLATE_DAYS = { meal: 1, day: 1, week: 7, month: 7 };

function systemPrompt(horizon, lang) {
  const cats = listCategories();
  const catalog = listProducts()
    .filter((p) => p.isActive !== false)
    .map((p) => `${p.id} ${p.name} (${(p.aliases || []).slice(0, 2).join('/')}) ${p.unit}`)
    .join('; ');
  const days = TEMPLATE_DAYS[horizon] || 1;
  return [
    'You are a South-Indian dietitian planning meals ONLY from this grocery catalog.',
    `Categories: ${cats.map((c) => c.name).join(', ')}.`,
    `Catalog items (id name aliases unit): ${catalog}.`,
    `Return EXACTLY ${days} day object(s) in "days" — no more.${
      horizon === 'month'
        ? ' These seven days are a rotation the app repeats across the month.'
        : ''
    }`,
    'Keep it compact: max 4 short steps per meal (≤ 12 words each), dish names ≤ 5 words.',
    'Return STRICT JSON: { title, summary, days:[{ day, meals:[{ slot, name, items:[{productId, grams}], steps, prepMinutes }] }], cautions }.',
    'Every productId MUST be from the catalog. No prose outside JSON.',
    languageClause(lang),
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Parse model output into an object, tolerating a run that got cut off mid-array (long horizons).
 * Mirrors the client's extractJSON: try whole, then the first {...} block, then keep every complete
 * day object and close the structure. Throws only if nothing usable survives.
 */
function extractJSON(text) {
  const t = String(text || '').trim();
  try {
    return JSON.parse(t);
  } catch {}
  const m = t.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      return JSON.parse(m[0]);
    } catch {}
  }
  const cut = Math.max(t.lastIndexOf('{ "day"'), t.lastIndexOf('{"day"'));
  if (cut > 0) {
    const head = t.slice(0, cut).replace(/,\s*$/, '');
    try {
      return JSON.parse(`${head}]}`);
    } catch {}
  }
  throw fail(502, 'AI_INCOMPLETE', 'The planner sent an incomplete plan. Please try again.');
}

async function callGroq(key, prompt, user) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: 'openai/gpt-oss-120b',
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: user },
      ],
      temperature: 0.6,
      max_tokens: 12000,
      response_format: { type: 'json_object' },
    }),
  });
  if (r.status === 429 || r.status === 413)
    throw fail(503, 'AI_BUSY', 'The planner is busy right now. Please try again in a minute.');
  if (!r.ok) throw fail(502, 'AI_UPSTREAM', `Planner upstream error (${r.status}).`);
  const data = await r.json();
  return extractJSON(data.choices?.[0]?.message?.content || '{}');
}

async function callGemini(key, prompt, user) {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${key}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: prompt }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 12000 },
      }),
    },
  );
  if (!r.ok) throw fail(502, 'AI_UPSTREAM', `Planner upstream error (${r.status}).`);
  const data = await r.json();
  return extractJSON(data.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '{}');
}

/**
 * Server-side shape check of the model's plan (security pentest 21 Nov 2026). The model's JSON used
 * to be returned untouched, so a prompt-injected reply could carry invented productIds, absurd or
 * negative grams, and extra keys (price, action, tool_call) to whatever consumes it. We now rebuild
 * the plan from the known keys only, keep items whose productId is a real active catalog product,
 * and clamp grams. The app's normalisePlan (apps/customer/src/lib/ai.js) still does its own
 * tighter clamps and computes every calorie; this keeps the same field names it reads.
 */
const PLAN_MIN_G = 1;
const PLAN_MAX_G = 2000;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
function sanitisePlan(raw) {
  const ids = new Set(
    listProducts()
      .filter((p) => p.isActive !== false)
      .map((p) => p.id),
  );
  const days = (Array.isArray(raw?.days) ? raw.days : []).slice(0, 31).map((d, di) => ({
    day: Number.isInteger(d?.day) && d.day > 0 && d.day <= 31 ? d.day : di + 1,
    meals: (Array.isArray(d?.meals) ? d.meals : []).slice(0, 8).map((m) => ({
      slot: str(m?.slot, 20),
      name: str(m?.name, 120),
      items: (Array.isArray(m?.items) ? m.items : [])
        .filter((it) => it && typeof it.productId === 'string' && ids.has(it.productId))
        .slice(0, 20)
        .map((it) => {
          const g = Number(it.grams);
          return {
            productId: it.productId,
            grams: Number.isFinite(g)
              ? Math.min(PLAN_MAX_G, Math.max(PLAN_MIN_G, Math.round(g)))
              : PLAN_MIN_G,
          };
        }),
      steps: (Array.isArray(m?.steps) ? m.steps : []).slice(0, 8).map((x) => str(x, 240)),
      prepMinutes: Math.min(240, Math.max(0, Math.round(Number(m?.prepMinutes) || 0))),
    })),
  }));
  return {
    title: str(raw?.title, 120),
    summary: str(raw?.summary, 600),
    days,
    cautions: (Array.isArray(raw?.cautions) ? raw.cautions : [])
      .slice(0, 10)
      .map((x) => str(x, 240)),
  };
}

// Access is checked FIRST (security pentest 21 Nov 2026): the limiter used to run before it and
// spend the shared daily AI unit, so a customer without AI access could drain the cap for everyone.
aiRouter.post(
  '/plan',
  requireAiAccess,
  planLimiter,
  validateBody(PlanBody),
  asyncHandler(async (req, res) => {
    const groq = process.env.GROQ_API_KEY;
    const gemini = process.env.GEMINI_API_KEY;
    if (!groq && !gemini) {
      // The setting's name is for whoever runs the server, not for the customer holding the phone.
      console.error('[ai] planner refused: neither GROQ_API_KEY nor GEMINI_API_KEY is set');
      throw fail(501, 'NOT_IMPLEMENTED', 'The planner is not available just now.');
    }
    // Spend the shared daily unit only for a request that will really reach the model.
    if (!takeDaily('ai'))
      throw fail(503, 'DAILY_LIMIT', 'The planner is resting for today. Please try tomorrow.');

    const prompt = systemPrompt(req.body.horizon, req.body.lang);
    const user = JSON.stringify({
      profile: req.body.profile || {},
      request: req.body.request || '',
      horizon: req.body.horizon,
    });
    // Try the primary provider; if it errors (Groq's free tier is only 8k tokens/min, so a second
    // plan within a minute 429s), fall back to the other provider so the customer still gets a plan.
    const providers = [
      groq && (() => callGroq(groq, prompt, user)),
      gemini && (() => callGemini(gemini, prompt, user)),
    ].filter(Boolean);
    let plan;
    let lastErr;
    for (const run of providers) {
      try {
        plan = await run();
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!plan) throw lastErr || fail(502, 'AI_UPSTREAM', 'The planner is unavailable right now.');
    res.json({ plan: sanitisePlan(plan) });
  }),
);

/**
 * POST /ai/identify — point the camera at a vegetable, get the product.
 *
 * Unlike /plan this is for CUSTOMERS, so it is not behind requireAiAccess — any signed-in number
 * can use it. That makes the rate limit the only thing between us and a bill: every call sends a
 * photograph to a vision model at a flat 2,048 input tokens per image, so a loop left running is
 * real money. Hence a tighter window than the planner's.
 */
const IDENT_WINDOW_MS = 5 * 60 * 1000;
const IDENT_MAX = 15; // photographs per window per IP
const identHits = new Map();

function identifyLimiter(req, _res, next) {
  // Counted per network (/64 for IPv6) AND per account (review #24): either alone can be
  // sidestepped — many addresses from one phone, or many accounts behind one address.
  const now = Date.now();
  const keys = [`ip:${ipBucket(clientIp(req))}`, `c:${req.customerId || 'anon'}`];
  const recents = keys.map((k) =>
    (identHits.get(k) || []).filter((t) => now - t < IDENT_WINDOW_MS),
  );
  if (recents.some((r) => r.length >= IDENT_MAX)) {
    keys.forEach((k, i) => identHits.set(k, recents[i]));
    return next(fail(429, 'RATE_LIMITED', 'Too many photos. Please try again in a few minutes.'));
  }
  // The daily AI unit is taken in the handler, after validation and the image check (security
  // pentest 21 Nov 2026) — a malformed or non-image body must not spend the shared allowance.
  keys.forEach((k, i) => identHits.set(k, [...recents[i], now]));
  if (identHits.size > 5000)
    for (const [k, v] of identHits) {
      const live = v.filter((t) => now - t < IDENT_WINDOW_MS);
      if (live.length === 0) identHits.delete(k);
      else identHits.set(k, live);
    }
  next();
}

// Base64 inflates by about a third, so this is roughly a 3 MB photograph. The app downscales before
// sending; this is the backstop for anything that does not.
const MAX_BASE64 = 4 * 1024 * 1024;

const IdentifyBody = z.object({
  imageBase64: z.string().min(32).max(MAX_BASE64),
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']).default('image/jpeg'),
});

aiRouter.post(
  '/identify',
  identifyLimiter,
  validateBody(IdentifyBody),
  asyncHandler(async (req, res) => {
    const key = process.env.GROQ_API_KEY;
    if (!key) {
      console.error('[ai] photo search refused: GROQ_API_KEY is not set on the server');
      throw fail(501, 'NOT_IMPLEMENTED', 'Photo search is not available just now.');
    }

    // Verify the bytes really are the declared image (security pentest 21 Nov 2026), as /meals/log
    // does: the schema alone let any bytes — SVG/script, base64 garbage — through to a paid vision
    // call. Rebuild the data URL from the decoded buffer so only clean base64 is ever forwarded.
    const buffer = Buffer.from(req.body.imageBase64, 'base64');
    try {
      assertRealImage(buffer, req.body.contentType);
    } catch {
      throw fail(422, 'VALIDATION', 'That file is not a valid image.');
    }
    if (!takeDaily('ai'))
      throw fail(
        503,
        'DAILY_LIMIT',
        'Photo search is resting for today. Please try again tomorrow.',
      );

    const products = listProducts();
    // A 640 px copy for the model (lib/vision-image.js): ~10× less to send and a faster reply.
    const dataUrl = toDataUrl(await shrinkForVision(buffer, req.body.contentType));

    // A customer is holding a phone up to a vegetable. If the model is slow, saying so beats a
    // spinner that never ends.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 20000);
    let raw;
    try {
      raw = await callVision(key, { prompt: visionPrompt(products), dataUrl, signal: ac.signal });
    } catch (e) {
      if (e.name === 'AbortError')
        throw fail(504, 'UPSTREAM_TIMEOUT', 'That took too long. Please try again.');
      if (isRateLimited(e))
        throw fail(503, 'AI_BUSY', 'Photo search is busy right now. Please try again in a minute.');
      req.log?.error({ err: e }, '[identify] vision call failed');
      throw fail(502, 'UPSTREAM', 'Could not read that photo. Please try again.');
    } finally {
      clearTimeout(timer);
    }

    const out = resolve(products, parseReply(raw));
    res.json({
      label: out.label,
      confidence: out.confidence,
      via: out.via,
      product: out.product ? productPublic(out.product) : null,
      alternatives: out.alternatives.map(productPublic),
    });
  }),
);
