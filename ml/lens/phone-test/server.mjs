/**
 * Try Drishti with a real phone camera, without the app, an install, or the live server.
 *
 *   node ml/lens/phone-test/server.mjs            (from the repository root)
 *
 * Open the printed address on a phone that is on the same Wi-Fi. Each photo goes to this computer only
 * and through the same code the server runs (apps/api/src/lib/lens-model.js, as when LENS_GROQ=off):
 * no Groq, no account, nothing sent anywhere else. The address holds a random code, so other people on
 * the Wi-Fi cannot use it by guessing.
 *
 * Kept: one line per photo in ml/lens/runs/phone-test.jsonl (what Drishti said, and whether you tapped
 * right or wrong). With "Teach Drishti with my photos" ticked, a photo you judged is also kept in
 * ml/lens/data/phone/ as a lesson. After every LESSONS new ones Drishti retrains by itself
 * (scripts/drishti_train.py learn) and the new version replaces the old ONLY if it does as well or better in
 * the exam: a few wrong taps must not make it worse. Earlier versions stay in <model>/before/.
 *
 * LENS_MODEL_DIR: the model folder to try and to teach (default ml/lens/runs/drishti). The model the live
 * server ships (apps/api/models/lens) is never changed from here.
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const LENS = join(HERE, '..');
const MODEL = process.env.LENS_MODEL_DIR || join(LENS, 'runs', 'drishti');
process.env.LENS_MODEL_DIR = MODEL;
const LESSONS = Number(process.env.LESSONS) || 5;
const lens = await import('../../../apps/api/src/lib/lens-model.js');
const PORT = Number(process.env.PORT) || 8787;
// PHONE_RUNS / PHONE_KEEP: other folders, so a trial of this page never mixes with real lessons.
const RUNS = process.env.PHONE_RUNS || join(LENS, 'runs');
const KEEP = process.env.PHONE_KEEP || join(LENS, 'data', 'phone');
mkdirSync(RUNS, { recursive: true });

// A stable code, so the address on the phone keeps working after a restart.
const codeFile = join(RUNS, 'phone-test.code');
if (!existsSync(codeFile)) writeFileSync(codeFile, randomBytes(4).toString('hex'));
const CODE = readFileSync(codeFile, 'utf8').trim();

// Today's live product list (public), remembered for when there is no internet.
const catFile = join(RUNS, 'phone-test.catalogue.json');
let products = [];
try {
  const r = await fetch('https://api.fooducia.in/api/v1/catalog', {
    signal: AbortSignal.timeout(15000),
  });
  const d = await r.json();
  products = d.products || d.data?.products || d.data || d;
  writeFileSync(catFile, JSON.stringify(products));
} catch {
  if (existsSync(catFile)) products = JSON.parse(readFileSync(catFile, 'utf8'));
}
if (!Array.isArray(products) || !products.length) throw new Error('no product list');

const nameOf = new Map(products.map((p) => [p.id, p.name]));
let gate;
let keyOf; // what the list on the phone says -> the model's own key
let CHOICES;
const keyName = (k) =>
  k === 'other'
    ? 'Not a vegetable or fruit'
    : gate.names?.[k] || nameOf.get(gate.productIds[k]) || k;
function readGate() {
  gate = JSON.parse(readFileSync(join(MODEL, 'gate.json'), 'utf8'));
  keyOf = new Map(gate.keys.map((k) => [keyName(k), k]));
  CHOICES = [...keyOf.keys()].sort((x, y) => x.localeCompare(y));
}
readGate();

// Learning: one at a time, in its own process, so photos are still answered meanwhile.
const learnt = { state: 'idle', note: '', waiting: 0 };
// The trainer needs its saved exam; until there is one, lessons are collected and wait.
const canLearn = () => !!gate.head && existsSync(join(LENS, 'runs', 'india', 'exam_final.npz'));
function lessonsWaiting() {
  const f = join(MODEL, 'lessons.json');
  const done = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).photos : {};
  if (!existsSync(KEEP)) return 0;
  return readdirSync(KEEP).filter(
    (n) =>
      n.endsWith('.json') &&
      !done[`phone_${n.slice(0, -5)}.jpg`] &&
      JSON.parse(readFileSync(join(KEEP, n), 'utf8')).key,
  ).length;
}
learnt.waiting = lessonsWaiting();
function learn() {
  if (learnt.state === 'learning' || !canLearn()) return;
  learnt.state = 'learning';
  learnt.waiting = 0;
  const run = spawn(join(LENS, '.venv/bin/python'), ['scripts/drishti_train.py', 'learn', MODEL], {
    cwd: LENS,
    env: { ...process.env, PYTHONPATH: 'scripts', HF_HUB_OFFLINE: '1', LENS_ENC: gate.arch },
  });
  let text = '';
  for (const o of [run.stdout, run.stderr]) o.on('data', (d) => (text = (text + d).slice(-20000)));
  run.on('close', async (code) => {
    writeFileSync(join(RUNS, 'phone-learn.log'), text);
    learnt.state = 'idle';
    const at = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
    if (code === 0) {
      lens._resetLensModel();
      readGate();
      await lens.warmLensModel();
      learnt.note = `Learned from your photos at ${at}`;
    } else if (code === 3)
      learnt.note = `Tried to learn at ${at}, but did worse in the exam, so nothing changed`;
    else if (code !== 4) learnt.note = `Could not learn at ${at}; the old version is still in use`;
    console.log(`[learn] exit ${code}: ${learnt.note}`);
    learnt.waiting = code === 0 || code === 3 ? lessonsWaiting() : 0;
    if (learnt.waiting >= LESSONS) learn();
  });
}
const photos = new Map(); // id -> photo waiting for right / wrong, in memory only

async function answer(buffer) {
  const t0 = Date.now();
  // Same steps as POST /ai/identify with LENS_GROQ=off.
  const own = await lens.classify(buffer);
  if (!own) throw new Error(lens.lensModelStatus().error || 'the model did not load');
  let looks = own;
  if (!lens.modelAnswer(own, products)) looks = await lens.withCentreLook(buffer, own);
  const out = lens.modelOnly(looks, products, own);
  return {
    ms: Date.now() - t0,
    label: out.product ? out.product.name : out.label,
    sold: !!out.product,
    sure: out.confidence >= 0.75,
    confidence: out.confidence,
    related: (out.alternatives || []).slice(0, 4).map((p) => p.name),
    ranked: looks.ranked
      .slice(0, 5)
      .map((r) => ({ name: keyName(r.key), p: Math.round(r.p * 1000) / 10 })),
  };
}

const read = (req, max) =>
  new Promise((ok, no) => {
    const parts = [];
    let n = 0;
    req.on('data', (c) => {
      n += c.length;
      if (n > max) {
        no(new Error('too big'));
        req.destroy();
      } else parts.push(c);
    });
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', no);
  });

const score = () => {
  const f = join(RUNS, 'phone-test.jsonl');
  const rows = existsSync(f)
    ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
  return {
    right: rows.filter((r) => r.right).length,
    total: rows.length,
    learning: learnt.state === 'learning',
    note: learnt.note,
    next: canLearn() ? Math.max(1, LESSONS - learnt.waiting) : null,
    waiting: learnt.waiting,
  };
};

const server = createServer(async (req, res) => {
  const json = (code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  try {
    const path = new URL(req.url, 'http://x').pathname;
    if (!path.startsWith(`/${CODE}`)) return json(404, { error: 'not found' });
    const what = path.slice(CODE.length + 1);
    if (req.method === 'GET' && (what === '' || what === '/')) {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      return res.end(
        readFileSync(join(HERE, 'page.html'), 'utf8')
          .replace('__BASE__', `/${CODE}`)
          .replace('__CHOICES__', JSON.stringify(CHOICES).replace(/</g, '\\u003c')),
      );
    }
    if (req.method === 'GET' && what === '/score') return json(200, score());
    if (req.method === 'POST' && what === '/photo') {
      const buffer = await read(req, 12 * 1024 * 1024);
      const out = await answer(buffer);
      const id = randomBytes(6).toString('hex');
      photos.set(id, { buffer, out });
      // Every answer, marked or not (never the photo), so "did it respond?" can always be checked.
      appendFileSync(
        join(RUNS, 'phone-seen.jsonl'),
        JSON.stringify({
          at: new Date().toISOString(),
          id,
          said: out.label,
          confidence: out.confidence,
          ms: out.ms,
        }) + '\n',
      );
      if (photos.size > 20) photos.delete(photos.keys().next().value);
      return json(200, { id, ...out });
    }
    if (req.method === 'POST' && what === '/verdict') {
      const v = JSON.parse((await read(req, 4096)).toString());
      const p = photos.get(v.id);
      if (!v.right && !String(v.truth || '').trim())
        return json(422, { error: 'Say what it really is.' });
      if (!p) return json(410, { error: 'that photo is gone; take it again' });
      photos.delete(v.id);
      const truth = v.right ? p.out.label : v.truth;
      const key = keyOf.get(truth) || null; // null: something Drishti has no name for yet
      if (v.keep === true) {
        mkdirSync(KEEP, { recursive: true });
        writeFileSync(join(KEEP, `${v.id}.jpg`), p.buffer);
        writeFileSync(
          join(KEEP, `${v.id}.json`),
          JSON.stringify({ key, name: String(truth).slice(0, 80) }),
        );
        if (key) learnt.waiting++;
      }
      appendFileSync(
        join(RUNS, 'phone-test.jsonl'),
        JSON.stringify({
          at: new Date().toISOString(),
          model: gate.trainedOn,
          right: v.right === true,
          said: p.out.label,
          truth: String(truth).slice(0, 80),
          confidence: p.out.confidence,
          ranked: p.out.ranked,
          photo: v.keep === true ? `${v.id}.jpg` : null,
        }) + '\n',
      );
      if (learnt.waiting >= LESSONS) learn();
      return json(200, score());
    }
    json(404, { error: 'not found' });
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) json(500, { error: 'Could not read that photo. Please try again.' });
  }
});

await lens.warmLensModel();
if (learnt.waiting >= LESSONS) learn();
server.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
  console.log(
    `model: ${lens.lensModelStatus().state}, ${gate.keys.length - 1} vegetables and fruits, ${products.length} products`,
  );
  for (const ip of ips) console.log(`open on the phone: http://${ip}:${PORT}/${CODE}`);
});
