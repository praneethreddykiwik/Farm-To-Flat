/**
 * Our own camera-lens model: a small image classifier trained on our products (ml/lens/), asked
 * FIRST when a customer points the camera at produce. Groq is asked only when this model is not
 * sure enough (14 Dec 2026).
 *
 * The model files live in apps/api/models/lens/:
 *   lens.onnx  — the "eyes": Google's SigLIP 2 ViT-B/16 image encoder (Apache-2.0), never trained by us. Weights
 *                in 8 bits, maths in float (MatMulNBits, 98 MB), so every processor gives the same answer.
 *                Built by ml/lens/scripts/build_eyes.py.
 *   head.bin   — the "knowledge" (0.4 MB): what the eyes' 768 numbers mean, learned from ~37,000 openly licensed
 *                photos. Learning from feedback replaces only this file and gate.json (ml/lens/scripts/drishti_train.py).
 *   gate.json  — class keys, the product ids of the 51 things we sell, the names of the 78 we do not, and the rules:
 *                how sure is sure (per product) and when to say "we do not sell that".
 *
 * Safety:
 *   - Loaded lazily on the first photo, once; if the files are missing or the runtime fails to load,
 *     every photo simply goes to Groq as before (logged once).
 *   - Production runs it only when LENS_MODEL=on is set. Loaded, it adds about 200 MB of memory (measured
 *     15 Dec on a Mac, about the same as the model before it), so turn it on only once Render's memory graph shows the room, or after moving to the
 *     1 CPU / 2 GB plan. LENS_MODEL=off switches it off anywhere, without a deploy. Local runs and tests have it on.
 *   - The photo stays in memory on our server; nothing is stored or sent anywhere by this step.
 *   - On loading it names five of our own catalogue photos (models/lens/selfcheck/). If it gets any
 *     wrong, the model is treated as failed (admin AI usage page says why) rather than answering:
 *     15 Dec 2026, the first int8 build was right on a Mac but read every photo as potato or garlic
 *     on x86 servers without VNNI (see ml/lens/scripts/build_nbits.py).
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/**
 * Bounded concurrency for the model (16 Dec 2026).
 *
 * The encoder (SigLIP) and sharp both run on the libuv thread-pool. On the single small Render
 * instance a burst of photo searches pinned the one CPU and filled the pool, so ordinary requests
 * - including placing an order - queued behind them (measured: reads 1 ms -> 2 s). At most
 * LENS_MAX_CONCURRENT inferences run at once; a few more may wait, and anything past LENS_MAX_QUEUE
 * fails fast with LensBusyError so the rest of the app keeps breathing instead of stalling behind
 * the model.
 */
const MAX_CONCURRENT = Math.max(1, Number(process.env.LENS_MAX_CONCURRENT) || 2);
const MAX_QUEUE = Math.max(0, Number(process.env.LENS_MAX_QUEUE ?? 12));
let lensRunning = 0;
/** @type {{ resolve: (v?: any) => void, reject: (e: any) => void }[]} */
const lensWaiters = [];
export class LensBusyError extends Error {
  constructor() {
    super('Photo search is busy');
    this.code = 'LENS_BUSY';
  }
}
function acquireLens() {
  if (lensRunning < MAX_CONCURRENT) {
    lensRunning += 1;
    return Promise.resolve();
  }
  if (lensWaiters.length >= MAX_QUEUE) return Promise.reject(new LensBusyError());
  return new Promise((resolve, reject) => lensWaiters.push({ resolve, reject }));
}
function releaseLens() {
  const next = lensWaiters.shift();
  if (next) next.resolve();
  else lensRunning -= 1;
}
/** Run the model's CPU work under the gate so it can never starve the rest of the server. */
async function underLens(fn) {
  await acquireLens();
  try {
    return await fn();
  } finally {
    releaseLens();
  }
}

// LENS_MODEL_DIR: try another model folder (the phone test page does); never set on the server.
const DIR =
  process.env.LENS_MODEL_DIR ||
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'models', 'lens');

let loading = null;
let failedOnce = false;

export function lensModelEnabled(env = process.env) {
  // Forgiving about how the value was typed into a dashboard: ' on', "on" in quotes, ON, true, 1.
  const v = switchValue(env.LENS_MODEL);
  if (v !== null) return v;
  return env.NODE_ENV !== 'production';
}

/** A dashboard value read forgivingly: ' on', "on" in quotes, ON, true, 1 — and off, false, 0, no. */
function switchValue(raw) {
  const v = String(raw || '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim()
    .toLowerCase();
  if (['off', 'false', '0', 'no'].includes(v)) return false;
  if (['on', 'true', '1', 'yes'].includes(v)) return true;
  return null;
}

/**
 * May photo search ask Groq (or the next configured photo service) at all? LENS_GROQ=off pauses it
 * (owner, 15 Dec 2026: "let us rely on Drishti to see the output behaviour"): every photo is then
 * answered by our own model alone, and no photo leaves our server. Unset, or anything else, keeps
 * today's behaviour (Groq on), so a deploy by itself changes nothing.
 */
export function lensGroqEnabled(env = process.env) {
  return switchValue(env.LENS_GROQ) !== false;
}

let loadState = { state: 'not loaded yet', error: '' };

/**
 * Where the model stands on this server, for the admin AI usage page: 'off' (LENS_MODEL), 'not
 * loaded yet', 'ready', or 'failed' with the short reason (no stack, no paths beyond the message).
 */
export function lensModelStatus() {
  if (!lensModelEnabled()) return { state: 'off', error: '' };
  return loadState;
}

async function load() {
  const gatePath = join(DIR, 'gate.json');
  const modelPath = join(DIR, 'lens.onnx');
  if (!existsSync(gatePath) || !existsSync(modelPath)) throw new Error('lens model files missing');
  const gate = JSON.parse(readFileSync(gatePath, 'utf8'));
  const ort = await import('onnxruntime-node');
  const session = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
    // One thread: the server has half a CPU, and orders must not wait behind a photo.
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all',
  });
  const model = {
    gate,
    session,
    ort,
    head: gate.head ? readHead(join(DIR, gate.head), gate) : null,
  };
  await selfCheck(model);
  return model;
}

/**
 * What the model has learned (gate.head, under 1 MB): one row of numbers per class, then one offset
 * per class. Kept apart from lens.onnx, the 100 MB image reader that never changes, so teaching the
 * model from feedback replaces only this small file.
 */
function readHead(path, gate) {
  const raw = readFileSync(path);
  const n = gate.keys.length;
  const dim = raw.length / 4 / n - 1;
  if (!Number.isInteger(dim) || dim < 1) throw new Error('head file does not match gate.json');
  const all = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  return { n, dim, weights: all.subarray(0, n * dim), bias: all.subarray(n * dim) };
}

/** One preprocessed photo -> a probability per class. */
async function probabilities({ gate, session, ort, head }, input) {
  const out = await session.run({
    [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, gate.size, gate.size]),
  });
  const x = out[session.outputNames[0]].data;
  return softmax(head ? applyHead(x, head) : x, gate.temperature || 1);
}

/** Image features (scaled to length 1, as in training) through the learned numbers. Exported for tests. */
export function applyHead(x, { n, dim, weights, bias }) {
  if (x.length !== dim) throw new Error(`model gives ${x.length} numbers, head expects ${dim}`);
  let len = 0;
  for (let i = 0; i < dim; i++) len += x[i] * x[i];
  len = Math.sqrt(len) || 1;
  const z = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let v = 0;
    for (let i = 0; i < dim; i++) v += weights[k * dim + i] * x[i];
    z[k] = v / len + bias[k];
  }
  return z;
}

/** Our own catalogue photos the model must name, each with the key it must give. */
export const SELF_CHECK = ['pomegranate', 'tomato', 'potato', 'banana', 'lemon'];

/**
 * Throws when the model, on THIS machine, gets one of our catalogue photos wrong. Its maths can
 * differ by processor, and a model that has gone wrong does not fail: it answers confidently with
 * nonsense. Better to say "not available" (or ask Groq) than to call every fruit a potato.
 */
async function selfCheck(model) {
  const { gate } = model;
  const wrong = [];
  for (const key of SELF_CHECK) {
    const input = await preprocess(readFileSync(join(DIR, 'selfcheck', `${key}.jpg`)), gate);
    const p = await probabilities(model, input);
    const best = p.indexOf(Math.max(...p));
    if (gate.keys[best] !== key || p[best] < 0.5)
      wrong.push(`${key} read as ${gate.keys[best]} ${Math.round(p[best] * 100)}%`);
  }
  if (wrong.length) throw new Error(`self-check failed on this processor: ${wrong.join('; ')}`);
}

/** The loaded model, or null when it cannot be used (then the caller goes to Groq). */
export async function getLensModel() {
  if (!lensModelEnabled()) return null;
  if (!loading) {
    loading = load().then(
      (m) => {
        loadState = { state: 'ready', error: '' };
        return m;
      },
      (e) => {
        if (!failedOnce) console.error('[lens-model] not available, photos go to Groq:', e.message);
        failedOnce = true;
        loadState = { state: 'failed', error: String(e?.message || e).slice(0, 160) };
        return null;
      },
    );
  }
  return loading;
}

/**
 * Load the model at start-up and run one blank photo through it, so the first customer's photo does
 * not wait for the 99 MB file to load and self-check (about 1.7 s) or for the first, slowest, run.
 */
export async function warmLensModel() {
  if (!lensModelEnabled()) return false;
  const t0 = Date.now();
  const m = await getLensModel();
  if (!m) return false;
  await probabilities(m, new Float32Array(3 * m.gate.size * m.gate.size));
  console.log(`[lens-model] ready in ${Date.now() - t0} ms`);
  return true;
}

/** Test hook: forget the loaded model. */
export function _resetLensModel() {
  loading = null;
  failedOnce = false;
  loadState = { state: 'not loaded yet', error: '' };
}

/**
 * The same preprocessing the model was tested with (torchvision eval transform): shorter side to
 * `resize`, centre crop `size` x `size`, RGB scaled to 0-1, normalised by ImageNet mean/std, CHW.
 */
export async function preprocess(buffer, gate) {
  const { size, resize, mean, std } = gate;
  // Same as the timm eval transform the gate was set with: shorter side to `resize`, centre crop `size`.
  // limitInputPixels caps a decompression bomb (a tiny file that expands to hundreds of MB) at 50 MP.
  const { data, info } = await sharp(buffer, { failOn: 'none', limitInputPixels: 50_000_000 })
    .rotate()
    .resize({
      width: resize,
      height: resize,
      fit: 'outside',
      kernel: gate.interp === 'cubic' ? 'cubic' : 'linear',
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const left = Math.max(0, Math.floor((info.width - size) / 2));
  const top = Math.max(0, Math.floor((info.height - size) / 2));
  const out = new Float32Array(3 * size * size);
  const plane = size * size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const src = ((top + y) * info.width + (left + x)) * info.channels;
      const dst = y * size + x;
      for (let c = 0; c < 3; c++) out[c * plane + dst] = (data[src + c] / 255 - mean[c]) / std[c];
    }
  }
  return out;
}

export function softmax(logits, temperature = 1) {
  const z = Array.from(logits, (v) => v / temperature);
  const m = Math.max(...z);
  const e = z.map((v) => Math.exp(v - m));
  const s = e.reduce((a, b) => a + b, 0);
  return e.map((v) => v / s);
}

/**
 * Run the model on one photo.
 * @returns {Promise<{ ranked: {key: string, productId: string|null, p: number}[], gate: any } | null>}
 */
export async function classify(buffer) {
  const m = await getLensModel();
  if (!m) return null;
  const { gate } = m;
  const probs = await underLens(async () => probabilities(m, await preprocess(buffer, gate)));
  const ranked = probs
    .map((p, i) => ({ key: gate.keys[i], productId: gate.productIds[gate.keys[i]] ?? null, p }))
    .sort((a, b) => b.p - a.p);
  return { ranked, gate };
}

/** How much of the photo's middle the second look takes (see withCentreLook). */
export const CENTRE_CROP = 0.6;

/**
 * A second look at the middle of the photo, averaged with the first (whole-frame) look.
 *
 * The model learned from close-ups. A vegetable that fills only part of the frame — photographed
 * from across the counter, or on a laptop or phone screen with the page around it — is often missed
 * by the whole-frame look alone. Tested 15 Dec 2026 on 696 held-out produce photos at app-like
 * JPEG q55: right first guess 73.0% -> 73.6% and in the top three 86.2% -> 88.6% as taken; with the
 * produce small in the frame, 62.4% -> 70.3% and 75.1% -> 83.0%.
 *
 * Only for guesses: whether the model may answer ALONE is still decided on the whole-frame look,
 * which is what the gate was calibrated on. Costs one more model run, so callers use it only when
 * the first look was not sure.
 *
 * @returns {Promise<{ ranked: {key: string, productId: string|null, p: number}[], gate: any } | null>}
 */
export async function withCentreLook(buffer, first) {
  if (!first?.ranked?.length) return first ?? null;
  const second = await classifyCentre(buffer);
  return second ? averageLooks(first, second) : first;
}

/**
 * The centre look on its own: the model run on the middle CENTRE_CROP of the (downscaled) frame,
 * as a `{ ranked, gate }` just like {@link classify}. Split out from {@link withCentreLook} so the
 * lens service can serve it over HTTP (`/classify?look=centre`) while the averaging stays pure and
 * runs wherever the two looks are combined. Null when the model cannot be used.
 */
export async function classifyCentre(buffer) {
  const m = await getLensModel();
  if (!m) return null;
  const { gate } = m;
  // Cap the decode (bomb guard) and shrink before taking the raw RGB buffer - the old code decoded
  // the full image to raw (a big image became hundreds of MB and a slow second inference). The
  // centre 60% of a downscaled frame is the same crop the model sees, so nothing useful is lost.
  const { data, info } = await sharp(buffer, { failOn: 'none', limitInputPixels: 50_000_000 })
    .rotate()
    .resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const side = Math.max(1, Math.round(Math.min(info.width, info.height) * CENTRE_CROP));
  const crop = await sharp(data, {
    raw: { width: info.width, height: info.height, channels: info.channels },
  })
    .extract({
      left: Math.floor((info.width - side) / 2),
      top: Math.floor((info.height - side) / 2),
      width: side,
      height: side,
    })
    .jpeg({ quality: 90 })
    .toBuffer();
  const probs = await underLens(async () => probabilities(m, await preprocess(crop, gate)));
  const ranked = probs
    .map((p, i) => ({ key: gate.keys[i], productId: gate.productIds[gate.keys[i]] ?? null, p }))
    .sort((a, b) => b.p - a.p);
  return { ranked, gate };
}

/**
 * Average a first (whole-frame) look with a second (centre) look into one ranking — the pure half of
 * {@link withCentreLook}, so it works the same on a look computed here or returned by the lens
 * service. Each class's probability is the mean of the two; the first look's gate is kept.
 */
export function averageLooks(first, second) {
  if (!first?.ranked?.length) return first ?? null;
  if (!second?.ranked?.length) return first;
  const pOf = new Map(second.ranked.map((r) => [r.key, r.p]));
  const ranked = first.ranked
    .map((r) => ({ ...r, p: (r.p + (pOf.get(r.key) ?? 0)) / 2 }))
    .sort((a, b) => b.p - a.p);
  return { ranked, gate: first.gate };
}

/**
 * Decide whether the model's answer may be shown without asking Groq.
 *
 * Yes only when ALL hold: the top class is a product (not "other"), it is on the gate's allowlist,
 * its confidence reaches the gate's threshold (or the stricter per-product one in
 * gate.productThreshold, used for products with lookalikes we don't sell: apples look like
 * pomegranate, capsicum like chilli), and its product id is in today's live catalogue.
 * Pure function, so the rule is unit-tested without the model.
 *
 * @returns {{ product: any, alternatives: any[], label: string, confidence: number, rawP?: number, via: string } | null}
 */
export function modelAnswer(result, products, gate = result?.gate) {
  if (!result || !gate || !result.ranked?.length) return null;
  const top = result.ranked[0];
  const notSold = unsoldAnswer(result, products, gate);
  if (notSold) return notSold;
  if (!top.productId || top.key === 'other') return null;
  if (!(gate.allow || []).includes(top.key)) return null;
  // A product's own line, where tests set one (higher for lookalikes, lower where the model has
  // proved itself), replaces the general threshold.
  const own = gate.productThreshold?.[top.key];
  if (!(top.p >= (own ?? gate.threshold))) return null;
  const byId = new Map(products.map((p) => [p.id, p]));
  const product = byId.get(top.productId);
  if (!product) return null;
  const alternatives = result.ranked
    .slice(1)
    .filter((r) => r.productId && r.p >= 0.03 && byId.has(r.productId))
    .slice(0, 3)
    .map((r) => byId.get(r.productId));
  return {
    product,
    alternatives,
    label: product.name,
    confidence: Math.round(top.p * 100) / 100,
    via: 'model',
  };
}

/**
 * Produce the model knows by name but we do not sell (ivy gourd, mango, jackfruit...; gate.names).
 * Naming it beats forcing the photo onto our nearest product: the app then says "That looks like
 * ivy gourd", that we do not have it just now, and shows our closest products.
 *
 * Only above its own line (gate.unsoldThreshold, set on test photos so that a photo of something we
 * DO sell is almost never turned away). Once we start selling it, a catalogue product whose name or
 * other name is the same is offered instead, with no new model needed.
 *
 * Confidence is capped below the app's "sure" line, so it is always worded as a best guess.
 */
export function unsoldAnswer(result, products, gate = result?.gate) {
  const top = result?.ranked?.[0];
  const name = top && !top.productId ? gate?.names?.[top.key] : null;
  if (!name || !(top.p >= (gate.unsoldThreshold ?? 1))) return null;
  const byId = new Map(products.map((p) => [p.id, p]));
  const ours = result.ranked
    .filter((r) => r.productId && r.p >= RELATED_FLOOR && byId.has(r.productId))
    .map((r) => byId.get(r.productId));
  const product = products.find((p) => sameProduce(p, name)) || null;
  return {
    product,
    alternatives: ours,
    label: product ? product.name : name,
    confidence: Math.round(Math.min(0.6, top.p) * 100) / 100,
    rawP: top.p,
    via: product ? 'model-guess' : 'model-unsold',
  };
}

/** "Ivy gourd (dondakaya, tindora)" is the same thing as a product called Dondakaya or Ivy Gourd. */
function sameProduce(product, name) {
  const plain = (v) =>
    String(v || '')
      .toLowerCase()
      .replace(/[^a-z]+/g, ' ')
      .trim();
  const words = new Set(name.split(/[(),]/).map(plain).filter(Boolean));
  return [product.name, ...(product.aliases || [])].some((n) => words.has(plain(n)));
}

/** The lowest confidence at which the model's best product is still offered as a guess. */
export const GUESS_FLOOR = 0.15;

/**
 * When Groq could not answer (busy, down, timed out, nothing recognised), offer the model's best
 * guess rather than an error, always as a tentative "best guess" (confidence capped below the app's
 * "sure" line of 0.75) with the next likeliest products beside it. The best PRODUCT is used even
 * when the model's top class is "other": a phone photo with a hand, a counter and a bag in it often
 * looks "not ours" overall while still naming the right vegetable first among our products.
 */
export function modelGuess(result, products) {
  if (!result?.ranked?.length) return null;
  const notSold = unsoldAnswer(result, products);
  if (notSold) return notSold;
  const byId = new Map(products.map((p) => [p.id, p]));
  const ours = result.ranked.filter(
    (r) => r.productId && r.key !== 'other' && byId.has(r.productId),
  );
  const top = ours[0];
  if (!top || top.p < GUESS_FLOOR) return null;
  const product = byId.get(top.productId);
  const alternatives = ours
    .slice(1)
    .filter((r) => r.p >= 0.03)
    .slice(0, 3)
    .map((r) => byId.get(r.productId));
  return {
    product,
    alternatives,
    label: product.name,
    confidence: Math.round(Math.min(0.6, top.p) * 100) / 100,
    rawP: top.p,
    via: 'model-guess',
  };
}

/**
 * When an outside service answered, put our model's own best guess first among the alternatives if
 * it names a different product and is at least half sure. Groq sometimes names the wrong produce with
 * confidence; the right one is then a tap away under "Not it? It might be".
 */
export function withOwnAlternative(out, result, products) {
  const top = result?.ranked?.[0];
  if (!out || !top?.productId || top.key === 'other' || !(top.p >= 0.5)) return out;
  if (out.product?.id === top.productId) return out;
  const mine = products.find((p) => p.id === top.productId);
  if (!mine) return out;
  const rest = (out.alternatives || []).filter((p) => p.id !== mine.id);
  return { ...out, alternatives: [mine, ...rest].slice(0, 3) };
}

/** How far down our model's own ranking a related product may come from before name/category fill. */
export const RELATED_FLOOR = 0.005;

/**
 * Our model's answer when it is the ONLY one asked (LENS_GROQ=off): its best product, always, with
 * its next likeliest products as the related row. Below the gate it is marked a guess: confidence
 * capped at 0.6, under the app's "sure" line of 0.75, so the app says "Best guess · Looks like …".
 * The best PRODUCT is used even when "other" ranks first (see modelGuess). Null only when there is
 * no result at all (model off, missing or crashed).
 *
 * `related` is our model's own ranking (down to RELATED_FLOOR) — never names or categories first;
 * the caller fills any remaining places by name and category.
 *
 * When sure, the product is the first look's; the related row still comes from `result`.
 */
export function modelOnly(result, products, firstLook = result) {
  // Sure-or-not is judged on the whole-frame look the gate was calibrated on (`firstLook`); the
  // ranking shown may come from the two looks together (withCentreLook).
  const sure = modelAnswer(firstLook, products);
  const notSold = unsoldAnswer(result, products);
  if (notSold && sure?.via !== 'model') return notSold;
  const byId = new Map(products.map((p) => [p.id, p]));
  const ours = (result?.ranked || []).filter(
    (r) => r.productId && r.key !== 'other' && byId.has(r.productId),
  );
  const top = ours[0];
  if (!top) return null;
  const product = byId.get(top.productId);
  const alternatives = ours
    .slice(1)
    .filter((r) => r.p >= RELATED_FLOOR)
    .map((r) => byId.get(r.productId));
  if (sure) return { ...sure, alternatives };
  return {
    product,
    alternatives,
    label: product.name,
    confidence: Math.round(Math.min(0.6, top.p) * 100) / 100,
    rawP: top.p,
    via: 'model-guess',
  };
}
