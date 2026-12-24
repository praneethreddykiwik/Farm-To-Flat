/**
 * Drishti on its own server (Track C, 24 Dec 2026).
 *
 * The SAME apps/api codebase, started in "lens mode": a tiny HTTP service that runs the camera-lens
 * model (lib/lens-model.js) and nothing else. Running it apart from the main API means a burst of
 * photo searches can pin ITS cpu without ever slowing order handling on the API. The main API talks
 * to it through lib/lens-client.js and falls back to running the model in-process if this service is
 * unset or unreachable, so splitting it out can never make photo search worse.
 *
 *   Run:    node apps/api/src/lens-server.js
 *   Render: service f2f-lens — same repo/build, this start command, LENS_MODEL=on, LENS_SERVICE_TOKEN set.
 *
 * Contract:
 *   GET  /health                      → { ok, service:'f2f-lens', model:{enabled,state,error} }
 *   POST /classify?look=full|centre   → 200 { ranked:[{key,productId,p}], gate }
 *        headers: x-lens-token; body: raw image bytes
 *        → 401 unauthorized · 400 empty body · 503 busy / model unavailable · 500 classify failed
 *
 * Only the model's raw per-class ranking crosses the wire. Every catalogue/business rule (which
 * answer is "sure", the Groq fallback) stays in the main API — this service has no database and no
 * other routes.
 */
import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  classify,
  classifyCentre,
  warmLensModel,
  lensModelEnabled,
  lensModelStatus,
  LensBusyError,
} from './lib/lens-model.js';

const PORT = Number(process.env.PORT) || 8891;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

export const app = express();
app.disable('x-powered-by');

/** Fail closed: without a shared secret the service answers nothing, even in dev. */
function tokenOk(req) {
  const want = String(process.env.LENS_SERVICE_TOKEN || '').trim();
  if (!want) return false;
  const got = Buffer.from(String(req.header('x-lens-token') || ''), 'utf8');
  const exp = Buffer.from(want, 'utf8');
  return got.length === exp.length && timingSafeEqual(got, exp);
}

app.get('/health', (_req, res) => {
  const st = lensModelStatus();
  res.status(st.state === 'failed' ? 503 : 200).json({
    ok: st.state !== 'failed',
    service: 'f2f-lens',
    model: { enabled: lensModelEnabled(), ...st },
    ts: Date.now(),
  });
});

app.post('/classify', express.raw({ type: '*/*', limit: MAX_IMAGE_BYTES }), async (req, res) => {
  if (!tokenOk(req)) return res.status(401).json({ error: 'unauthorized' });
  const buffer = Buffer.isBuffer(req.body) ? req.body : null;
  if (!buffer || !buffer.length) return res.status(400).json({ error: 'empty body' });
  const look = req.query.look === 'centre' ? 'centre' : 'full';
  try {
    const result = look === 'centre' ? await classifyCentre(buffer) : await classify(buffer);
    // Model off, missing or crashed self-check → 503, so the client treats it as "no answer" and the
    // API's Groq net takes over (rather than the client spinning the model up in-process).
    if (!result) return res.status(503).json({ error: 'model unavailable' });
    return res.json(result);
  } catch (e) {
    if (e instanceof LensBusyError || e?.code === 'LENS_BUSY')
      return res.status(503).json({ error: 'busy', code: 'LENS_BUSY' });
    console.error('[lens-server] classify failed:', e?.message || e);
    return res.status(500).json({ error: 'classify failed' });
  }
});

// Only listen when run directly (not when imported by a test).
const runDirectly = process.argv[1] && process.argv[1].endsWith('lens-server.js');
if (runDirectly) {
  const server = app.listen(PORT, process.env.HOST || '0.0.0.0', () => {
    console.log(`[lens-server] listening on ${PORT}; model ${lensModelEnabled() ? 'on' : 'OFF'}`);
    // Load + warm the model now so the first photo doesn't wait ~1.7 s for the 94 MB file.
    void warmLensModel().catch((e) =>
      console.warn('[lens-server] warm-up failed:', e?.message || e),
    );
  });
  // Graceful shutdown so a deploy rollover doesn't cut a request mid-inference.
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 10_000).unref();
    });
  }
}
