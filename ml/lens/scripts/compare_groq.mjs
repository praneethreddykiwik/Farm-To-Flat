// Side-by-side: our lens model vs Groq on the same photos, through the API's own code paths.
//
// Each photo in the list goes through exactly what POST /ai/identify does:
//   ours: classify() -> modelAnswer() (answers alone) or modelGuess()
//   groq: shrinkForVision() -> callVision() -> parseReply() -> resolve()
// and both are timed. Photos must already be as the app sends them (scripts/make_groq_sample.py does that).
//
// Usage (from apps/api, key from an env file, never printed):
//   node --env-file=<path to .env> ../../ml/lens/scripts/compare_groq.mjs <sample.json> <out.jsonl> [gapMs]
// Stops early once Groq's own rate-limit headers show fewer than 60% of the day's requests left, so a test
// can never use up the quota the live app depends on.
import fs from 'node:fs';
import path from 'node:path';

const [, , samplePath, outPath, gapArg] = process.argv;
const GAP = Number(gapArg || 2500);
const api = path.resolve(process.cwd(), 'src');
const { classify, modelAnswer, modelGuess } = await import(path.join(api, 'lib/lens-model.js'));
const { callVision, parseReply, resolve, systemPrompt } = await import(
  path.join(api, 'lib/identify.js')
);
const { shrinkForVision, toDataUrl } = await import(path.join(api, 'lib/vision-image.js'));

const catalog = JSON.parse(
  fs.readFileSync(path.resolve(api, '../../../ml/lens/catalog-live.json'), 'utf8'),
);
const products = catalog.products;
const prompt = systemPrompt(products);

// Read Groq's rate-limit headers off every response, without touching the request.
let limits = {};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const res = await realFetch(url, init);
  if (String(url).includes('groq.com')) {
    limits = {};
    for (const [k, v] of res.headers) if (k.startsWith('x-ratelimit')) limits[k] = v;
  }
  return res;
};

const sample = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
const done = new Set(
  fs.existsSync(outPath)
    ? fs
        .readFileSync(outPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l).file)
    : [],
);
const out = fs.createWriteStream(outPath, { flags: 'a' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Warm the model once so the first photo's time is not the load time.
await classify(fs.readFileSync(sample[0].file));

let n = 0;
for (const it of sample) {
  if (done.has(it.file)) continue;
  const buf = fs.readFileSync(it.file);
  const row = { ...it };

  let t = performance.now();
  const r = await classify(buf);
  const ans = r && modelAnswer(r, products, r.gate);
  const guess = r && modelGuess(r, products);
  row.ours_ms = Math.round(performance.now() - t);
  row.ours_top = r?.ranked[0]?.productId ?? null;
  row.ours_top_p = r ? Math.round(r.ranked[0].p * 1000) / 1000 : null;
  row.ours_top3 = r ? r.ranked.slice(0, 3).map((x) => x.productId) : [];
  row.ours_answer = ans?.product?.id ?? null;
  row.ours_guess = guess?.product?.id ?? null;

  t = performance.now();
  try {
    const small = await shrinkForVision(buf, 'image/jpeg');
    const raw = await callVision({ prompt, dataUrl: toDataUrl(small) });
    const g = resolve(products, parseReply(raw));
    row.groq_product = g.product?.id ?? null;
    row.groq_label = g.label;
    row.groq_conf = g.confidence;
    row.groq_via = g.via;
  } catch (e) {
    row.groq_error = String(e?.code || e?.status || e?.message || e).slice(0, 80);
  }
  row.groq_ms = Math.round(performance.now() - t);
  out.write(JSON.stringify(row) + '\n');
  n++;

  const left = Number(limits['x-ratelimit-remaining-requests']);
  const cap = Number(limits['x-ratelimit-limit-requests']);
  if (n === 1 || n % 25 === 0)
    console.log(
      `${n} done; groq ${row.groq_ms} ms, ours ${row.ours_ms} ms; limits`,
      JSON.stringify(limits),
    );
  if (cap && left < cap * 0.6) {
    console.log(`stopping: only ${left} of ${cap} Groq requests left today`);
    break;
  }
  if (row.groq_error && /429|rate/i.test(row.groq_error)) {
    console.log('rate limited; waiting 60 s');
    await sleep(60000);
  }
  await sleep(GAP);
}
out.end();
console.log('finished', n);
