/**
 * AI diet planner passthrough (contract, authenticated). Builds a system prompt from the live
 * catalog, asks the configured AI service with the SERVER-side key, and returns the model JSON after
 * a server-side shape check (sanitisePlan) — the app still validates it against the catalog and
 * computes every calorie itself. Owner: Vivek. In dev the app calls providers directly with
 * EXPO_PUBLIC keys; this server route is the production path and stays behind the in-memory per-IP
 * rate limiter below (planLimiter) — the upstream models cost real money, so /plan is capped per caller.
 *
 * Which service answers, and which one is tried next when it fails, is decided in
 * lib/ai-providers.js (Groq, Gemini, Together or any OpenAI-style service, by environment key).
 * With no key configured it returns 501 (honest) rather than pretending — set GROQ_API_KEY or
 * GEMINI_API_KEY in apps/api env to enable it.
 */
import { Router } from 'express';
import { z } from 'zod';
import { ApiError, asyncHandler, fail } from '../http.js';
import { clientIp, ipBucket } from '../lib/edge.js';
import { takeDaily } from '../lib/spend-cap.js';
import { shrinkForVision, toDataUrl } from '../lib/vision-image.js';
import { assertRealImage } from '../lib/storage.js';
import { validateBody } from '../validate.js';
import { safeRecord } from '../lib/validators.js';
import { listCategories, listProducts } from '../store.js';
import {
  callVision,
  isRateLimited,
  parseItems,
  relatedFor,
  resolveItems,
  systemPrompt as visionPrompt,
} from '../lib/identify.js';
import { aiReady, chatJSON } from '../lib/ai-providers.js';
import { plannerAccessFor } from '../lib/planner-access.js';
import { productPublic } from '../serialize.js';
import {
  lensGroqEnabled,
  lensModelEnabled,
  modelAnswer,
  modelGuess,
  modelOnly,
} from '../lib/lens-model.js';
// classifyPhoto / secondLook run the model on its own server when one is configured (Track C), and
// in-process otherwise — see lib/lens-client.js. The decision functions above stay here.
import { classifyPhoto, secondLook } from '../lib/lens-client.js';
import { OWN_MODEL_ID, OWN_MODEL_NAME, lastWinner, recordAi } from '../lib/ai-usage.js';

/** The letter shown for an answer from an outside service: G for Groq (and Gemini), T for Together. */
const letterOf = (provider) =>
  String(provider || 'groq')
    .charAt(0)
    .toUpperCase();
import { getOps, getSettings } from '../ops-store.js';
import { familyClause, householdForReply } from '../lib/planner-household.js';

export const aiRouter = Router();

/**
 * After Groq says "rate limited", photos skip it for a minute and get our own model's answer at
 * once, instead of a wait and a "please try again" (Groq allows only a few photos a minute).
 */
const GROQ_REST_MS = 60_000;
let groqRestUntil = 0;
export const __resetGroqRest = () => {
  groqRestUntil = 0;
};

/**
 * Hard access gate for the AI planner. The route already runs behind requireAuth (any signed-in
 * number), but the planner is for AI-enabled staff (super admin) only — a normal customer must never
 * reach it, even by deep-linking the screen or crafting the request by hand. We resolve the caller's
 * number to a staff record and require AI access; everyone else gets 403. This is the real boundary —
 * the hidden tab on the client is only cosmetic.
 */
function requireAiAccess(req, _res, next) {
  // WP-6: AI staff as before, plus consenting customers once the owner opens it (planner-access.js).
  if (!plannerAccessFor(req.customerId).allowed)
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
  profile: safeRecord(z.any()).optional(),
  request: z.string().max(2000).optional(),
  horizon: z.enum(['meal', 'day', 'week', 'month']).default('day'),
  // The reading language the plan's prose should come back in. Unknown/absent → English.
  lang: z.enum(['en', 'hi', 'te']).optional(),
  // Rapture7 row 8: "Just me" or "My family". Two whole numbers, nothing about the people.
  // Absent → the choice saved on this account (GET/PUT /meals/household), else "Just me".
  household: z
    .object({
      mode: z.enum(['personal', 'family']),
      adults: z.number().int().min(1).max(12).optional(),
      children: z.number().int().min(0).max(12).optional(),
    })
    .strict()
    .optional(),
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

function systemPrompt(horizon, lang, household, childPortion) {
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
    familyClause(household, childPortion),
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

/**
 * What the customer is told when no service could make a plan. A failure we raised ourselves
 * (an incomplete plan) passes through; a service's own error becomes "busy" or "upstream error",
 * and never carries the service's reply.
 */
function planFailure(e) {
  if (e instanceof ApiError) return e;
  if (isRateLimited(e))
    return fail(503, 'AI_BUSY', 'The planner is busy right now. Please try again in a minute.');
  const status = Number.isInteger(e?.status) && e.status > 0 ? e.status : 'no reply';
  return fail(502, 'AI_UPSTREAM', `Planner upstream error (${status}).`);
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
    if (!aiReady('text')) {
      // The setting's name is for whoever runs the server, not for the customer holding the phone.
      console.error('[ai] planner refused: no AI key is set (GROQ_API_KEY or GEMINI_API_KEY)');
      throw fail(501, 'NOT_IMPLEMENTED', 'The planner is not available just now.');
    }
    // Spend the shared daily unit only for a request that will really reach the model. It is one
    // unit per request, however many services end up being tried.
    if (!(await takeDaily('ai')))
      throw fail(503, 'DAILY_LIMIT', 'The planner is resting for today. Please try tomorrow.');

    // Family or just me: the request's choice, else the one saved on this account. The child
    // share is the admin's setting (planner.childPortion).
    const saved = getOps('plannerHousehold', req.customerId);
    const household = householdForReply(
      req.body.household || saved,
      getSettings('planner').childPortion,
    );
    const prompt = systemPrompt(req.body.horizon, req.body.lang, household, household.childPortion);
    const user = JSON.stringify({
      profile: req.body.profile || {},
      request: req.body.request || '',
      horizon: req.body.horizon,
      ...(household.mode === 'family'
        ? { household: { adults: household.adults, children: household.children } }
        : {}),
    });
    // Try the first service; if it errors, is over its allowance (Groq's free tier is only 8k
    // tokens/min, so a second plan within a minute 429s) or sends a plan that cannot be read, the
    // next one is asked, so the customer still gets a plan.
    let plan;
    try {
      plan = await chatJSON(
        { system: prompt, user, temperature: 0.6, maxTokens: 12000 },
        { accept: extractJSON },
      );
    } catch (e) {
      throw planFailure(e);
    }
    res.json({ plan: sanitisePlan(plan), household });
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
    // Verify the bytes really are the declared image (security pentest 21 Nov 2026), as /meals/log
    // does: the schema alone let any bytes — SVG/script, base64 garbage — through to a paid vision
    // call. Rebuild the data URL from the decoded buffer so only clean base64 is ever forwarded.
    const buffer = Buffer.from(req.body.imageBase64, 'base64');
    try {
      assertRealImage(buffer, req.body.contentType);
    } catch {
      throw fail(422, 'VALIDATION', 'That file is not a valid image.');
    }
    const products = listProducts();
    // `by` is what the app prints under the answer: our own model's name, or the first letter of
    // the service that answered instead (G for Groq).
    //
    // `items` is every fruit or vegetable seen, each with a few related products; the top-level
    // fields repeat the first item for app versions that show only one answer.
    const send = (out, by) => {
      const items = (
        out.items || [
          {
            ...out,
            // Our model's own next guesses come before anything picked by name or category.
            related: relatedFor(products, out.product, {
              ids: [...(out.alternatives || []).map((p) => p.id), ...ownIds(0.02)],
              label: out.label,
            }),
          },
        ]
      ).map((it) => ({
        label: it.label,
        confidence: it.confidence,
        via: it.via,
        product: it.product ? productPublic(it.product) : null,
        related: (it.related || []).map(productPublic),
      }));
      const first = items[0] || {
        label: '',
        confidence: 0,
        via: 'none',
        product: null,
        related: [],
      };
      res.json({
        label: first.label,
        confidence: first.confidence,
        via: first.via,
        by,
        product: first.product,
        alternatives: first.related.slice(0, 3),
        items,
      });
    };
    // One record of our model's own call, once we know whether its answer was the one shown.
    let ownMs = 0;
    let ownErr = '';
    const logOwn = (win, guess = false) => {
      if (!lensModelEnabled()) return;
      // How sure it was of its best guess (never which product: no photo content is recorded), so
      // the admin page shows how close it came to answering alone.
      const top = own?.ranked?.[0];
      recordAi({
        e: 'own',
        m: OWN_MODEL_ID,
        k: 'local',
        ms: ownMs,
        ok: !ownErr && !!own,
        st: ownErr || (own ? undefined : 'model not loaded'),
        win,
        g: guess,
        gp: top?.p,
        go: top?.key === 'other',
      });
    };
    const sendGuess = (guess) => {
      logOwn(true, true);
      return send(guess, OWN_MODEL_NAME);
    };

    // 1. Our own model first (lib/lens-model.js). It answers by itself only when it is sure AND the
    //    product is one its tests showed it gets right; otherwise the photo goes on to Groq below.
    //    Any failure here is logged and ignored: Groq is the safety net.
    let own = null;
    // Our model's likeliest products, best first, skipping "not one of ours".
    const ownIds = (floor) =>
      (own?.ranked || [])
        .filter((r) => r.productId && r.key !== 'other' && r.p >= floor)
        .map((r) => r.productId);
    const t0 = Date.now();
    try {
      own = await classifyPhoto(buffer);
    } catch (e) {
      ownErr = 'error';
      req.log?.warn({ err: e }, '[identify] own model failed; asking Groq');
    }
    ownMs = Date.now() - t0;

    // Groq paused (LENS_GROQ=off): our model answers every photo by itself — its best product,
    // marked a guess below the gate, with its next likeliest products as the related row. Nothing
    // is sent to any outside service and the daily AI allowance is not spent.
    if (!lensGroqEnabled()) {
      // Not sure from the whole photo: a second look at its middle, averaged in (lib/lens-model.js),
      // finds produce that fills only part of the frame. A failure there keeps the first look.
      let looks = own;
      if (own && !modelAnswer(own, products)) {
        const t1 = Date.now();
        try {
          looks = await secondLook(buffer, own);
        } catch (e) {
          req.log?.warn({ err: e }, '[identify] second look failed; using the first');
        }
        ownMs += Date.now() - t1;
      }
      const only = modelOnly(looks, products, own);
      if (only) {
        logOwn(true, only.via !== 'model');
        return send(only, OWN_MODEL_NAME);
      }
      logOwn(false);
      throw fail(
        503,
        'UNAVAILABLE',
        'Photo search is not available just now. Please try again soon.',
      );
    }

    const mine = modelAnswer(own, products);
    if (mine) {
      logOwn(true, mine.via !== 'model');
      return send(mine, OWN_MODEL_NAME);
    }

    // 2. Groq (or the next configured photo service).
    if (!aiReady('vision')) {
      const guess = modelGuess(own, products);
      if (guess) return sendGuess(guess);
      console.error(
        '[ai] photo search refused: no AI key with a photo model is set on the server (GROQ_API_KEY or GEMINI_API_KEY)',
      );
      throw fail(501, 'NOT_IMPLEMENTED', 'Photo search is not available just now.');
    }
    if (own && Date.now() < groqRestUntil) {
      const guess = modelGuess(own, products);
      if (guess) return sendGuess(guess);
    }
    if (!(await takeDaily('ai'))) {
      const guess = modelGuess(own, products);
      if (guess) return sendGuess(guess);
      throw fail(
        503,
        'DAILY_LIMIT',
        'Photo search is resting for today. Please try again tomorrow.',
      );
    }

    // A 640 px copy for the model (lib/vision-image.js): ~10× less to send and a faster reply.
    const dataUrl = toDataUrl(await shrinkForVision(buffer, req.body.contentType));

    // A customer is holding a phone up to a vegetable. If the model is slow, saying so beats a
    // spinner that never ends.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 20000);
    let raw;
    try {
      // Room for the photo model's thinking AND a list of items: with less, it can spend the whole
      // budget thinking and return nothing (Groq then fails with json_validate_failed).
      raw = await callVision({
        prompt: visionPrompt(products),
        dataUrl,
        signal: ac.signal,
        maxTokens: 2500,
      });
    } catch (e) {
      if (isRateLimited(e)) groqRestUntil = Date.now() + GROQ_REST_MS;
      // Groq could not answer: our model's tentative guess beats an error, when it has one.
      const guess = modelGuess(own, products);
      if (guess) {
        req.log?.warn({ err: e }, '[identify] Groq failed; answered with the own model guess');
        return sendGuess(guess);
      }
      logOwn(false);
      if (e.name === 'AbortError')
        throw fail(504, 'UPSTREAM_TIMEOUT', 'That took too long. Please try again.');
      if (isRateLimited(e))
        throw fail(503, 'AI_BUSY', 'Photo search is busy right now. Please try again in a minute.');
      req.log?.error({ err: e }, '[identify] vision call failed');
      throw fail(502, 'UPSTREAM', 'Could not read that photo. Please try again.');
    } finally {
      clearTimeout(timer);
    }

    const items = resolveItems(products, parseItems(raw), ownIds(0.05).slice(0, 3));
    // Groq recognised nothing we sell: our model's best guess beats "not found", when it has one.
    // (A firmer floor here: Groq may be right that the photo is not produce at all.)
    if (!items.some((it) => it.product)) {
      const guess = modelGuess(own, products);
      if (guess && guess.rawP >= 0.3) return sendGuess(guess);
    }
    logOwn(false);
    send(
      items.length
        ? { items }
        : { label: '', confidence: 0, via: 'none', product: null, alternatives: [] },
      letterOf(lastWinner()),
    );
  }),
);
