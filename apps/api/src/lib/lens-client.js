/**
 * Photo-search client (Track C, 24 Dec 2026).
 *
 * Run Drishti — the camera-lens model — on its OWN server when one is configured, so a burst of
 * photo searches never competes with order handling for CPU. When no service is configured, or when
 * the configured one is unreachable, the model is run in this process exactly as before. On top of
 * either path the caller (routes/ai.js) still has its Groq safety net, so photo search degrades
 * gracefully rather than failing.
 *
 * Config (all on the main API):
 *   LENS_SERVICE_URL        base URL of the lens service, e.g. https://f2f-lens.onrender.com.
 *                           Unset ⇒ run the model in-process, no behaviour change at all.
 *   LENS_SERVICE_TOKEN      shared secret, sent as `x-lens-token`; must match the service's own.
 *   LENS_SERVICE_TIMEOUT_MS per-call timeout in ms (default 8000).
 *
 * The wire carries only the model's raw per-class ranking (`{ ranked, gate }`). Every catalogue and
 * business rule — which answer is "sure", the Groq fallback — stays in the main API.
 */
import {
  classify as localClassify,
  averageLooks,
  withCentreLook as localWithCentreLook,
} from './lens-model.js';

export function lensServiceUrl(env = process.env) {
  return String(env.LENS_SERVICE_URL || '')
    .trim()
    .replace(/\/+$/, '');
}

/**
 * One-shot reachability check of the lens service, for /health?lens=1 — so the API→lens link can be
 * confirmed with a single curl, no app needed. Hits the service's own public /health (no token), with
 * a short timeout, and never throws. `configured:false` means no LENS_SERVICE_URL is set (the model
 * runs in-process). The fixed, env-configured target is not caller-controlled, so this is not an SSRF.
 *
 * @returns {Promise<{ configured: boolean, reachable?: boolean, status?: number, model?: string|null, ms?: number, error?: string }>}
 */
export async function pingLensService(env = process.env) {
  if (!lensServiceUrl(env)) return { configured: false };
  const base = lensServiceUrl(env);
  const timeoutMs = Math.min(4000, Math.max(1000, Number(env.LENS_SERVICE_TIMEOUT_MS) || 8000));
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(`${base}/health`, { signal: ac.signal });
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* a non-JSON body still proves the service answered */
    }
    return {
      configured: true,
      reachable: res.ok,
      status: res.status,
      model: body?.model?.state ?? null,
      ms: Date.now() - t0,
    };
  } catch (e) {
    return {
      configured: true,
      reachable: false,
      error: String(e?.message || e).slice(0, 120),
      ms: Date.now() - t0,
    };
  } finally {
    clearTimeout(timer);
  }
}

let warnedDown = false;
function warnOnce(err) {
  if (warnedDown) return;
  warnedDown = true;
  console.error(
    '[lens-client] lens service unreachable — running the model in-process:',
    err?.message || err,
  );
}

/** Test hook: let the "unreachable" warning fire again. */
export function _resetLensClientWarn() {
  warnedDown = false;
}

/**
 * Ask the lens service for one look. Returns `{ ranked, gate }`, or `null` when the service answers
 * 503 (busy or model unavailable) — the same "no answer, go to Groq" outcome the in-process gate's
 * LensBusyError produces. Throws only when the service cannot be reached or gives another error, so
 * the caller can fall back to running the model in-process.
 */
async function remoteClassify(buffer, look, env = process.env) {
  const base = lensServiceUrl(env);
  const token = String(env.LENS_SERVICE_TOKEN || '').trim();
  const timeoutMs = Math.max(1000, Number(env.LENS_SERVICE_TIMEOUT_MS) || 8000);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/classify?look=${look === 'centre' ? 'centre' : 'full'}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        ...(token ? { 'x-lens-token': token } : {}),
      },
      body: buffer,
      signal: ac.signal,
    });
    // 503 = busy / model off on the service. Mirror the in-process gate: no answer, not a reason to
    // spin the 94 MB model up locally — the caller's Groq net takes over.
    if (res.status === 503) return null;
    if (!res.ok) throw new Error(`lens service ${res.status}`);
    const json = await res.json();
    return json && Array.isArray(json.ranked) ? { ranked: json.ranked, gate: json.gate } : null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * First (whole-frame) look. Remote when a service is configured (falling back to in-process if it
 * cannot be reached), in-process otherwise. May return null (busy / model unavailable) or throw a
 * LensBusyError from the local path — routes/ai.js already treats both as "ask Groq".
 */
export async function classifyPhoto(buffer, env = process.env) {
  if (!lensServiceUrl(env)) return localClassify(buffer);
  try {
    return await remoteClassify(buffer, 'full', env);
  } catch (e) {
    warnOnce(e);
    return localClassify(buffer);
  }
}

/**
 * Second (centre) look, averaged into the first. Remote when configured (falling back to the
 * in-process second look if unreachable), in-process otherwise. Never throws for a missing second
 * look: it keeps the first look, exactly as before.
 */
export async function secondLook(buffer, first, env = process.env) {
  if (!first?.ranked?.length) return first ?? null;
  if (!lensServiceUrl(env)) return localWithCentreLook(buffer, first);
  try {
    const centre = await remoteClassify(buffer, 'centre', env);
    return centre ? averageLooks(first, centre) : first;
  } catch (e) {
    warnOnce(e);
    return localWithCentreLook(buffer, first);
  }
}
