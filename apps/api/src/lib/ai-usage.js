/**
 * Every AI answer the app gives, recorded — which feature asked, which model answered, how long it
 * took, how many tokens it used and whether it worked (14 Dec 2026, owner's ask: "track every model,
 * ours and Groq, how many requests a day, who uses it most, with filters").
 *
 * One event per model call:
 *   t   time (ms)            f   feature: lens | calories | planner | names
 *   e   engine: own | groq | gemini | together | custom        m   model id (ours: "Drishti v2")
 *   k   vision | text | local          ms  time taken     ok  it answered
 *   st  why not (HTTP status or a short code)               ti/to  tokens in / out (services only)
 *   c   customer id (none for operators)                    r   one id per customer request
 *   win the answer the customer was shown came from this call   g   shown as a tentative guess
 *
 * Stored per IST day in the generic ops table (kind "aiUsage", id = the date), so there is no new
 * table to create. A day keeps at most MAX_EVENTS calls in full; past that only the counts go on,
 * so the totals stay right on a very busy day without memory growing. Days older than KEEP_DAYS
 * are deleted. No photo, no prompt and no reply text is ever recorded.
 *
 * Writes are batched (every FLUSH_MS) and soft: a reporting record must never slow down or fail
 * the answer itself.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { getOps, listOps, putOpsSoft, removeOps } from '../ops-store.js';
import { addDaysISO, todayISO } from './dates.js';

export const OWN_MODEL_NAME = 'Drishti';
export const OWN_MODEL_ID = 'Drishti v2';
export const KEEP_DAYS = 60;
const MAX_EVENTS = 2000;
const FLUSH_MS = 30_000;

const ctx = new AsyncLocalStorage();

/** Run `fn` with `feature` and the request (read for its customer id when an event is recorded). */
export function withAi(feature, req, fn) {
  return ctx.run({ feature, req, r: randomUUID().slice(0, 8) }, fn);
}

/** Express middleware: every AI call made while handling this request is tagged with `feature`. */
export const aiFeature = (feature) => (req, _res, next) => withAi(feature, req, next);

/** The current request's tag, or a bare one for calls made outside a request (scripts, jobs). */
function current() {
  return ctx.getStore() || { feature: 'other', req: null, r: randomUUID().slice(0, 8) };
}

/** The engine whose answer this request showed (set by the last `win` record), if any. */
export const lastWinner = () => ctx.getStore()?.winner || null;

/** Which customer request this is, so attempts of one request can be grouped. */
export const requestTag = () => current().r;

// ---- the day's record, kept in memory and saved every FLUSH_MS ----
const dirty = new Set();
let timer = null;

function dayDoc(day) {
  return getOps('aiUsage', day) || { day, events: [], overflow: 0, extra: {} };
}

/** Memory copy of today's (and yesterday's, around midnight) record, so a write is not a re-read. */
const live = new Map();

function docFor(day) {
  if (!live.has(day)) live.set(day, dayDoc(day));
  return live.get(day);
}

/**
 * Record one model call. Never throws.
 * @param {{ e: string, m?: string, k?: string, ms?: number, ok: boolean, st?: string|number,
 *   ti?: number, to?: number, win?: boolean, g?: boolean, gp?: number, go?: boolean, f?: string }} ev
 */
export function recordAi(ev) {
  try {
    const c = current();
    const t = Date.now();
    const day = todayISO(t);
    const e = {
      t,
      f: ev.f || c.feature,
      e: ev.e,
      m: ev.m || '',
      k: ev.k || '',
      ms: Math.max(0, Math.round(ev.ms || 0)),
      ok: !!ev.ok,
      r: c.r,
    };
    if (ev.st != null && ev.st !== '') e.st = String(ev.st).slice(0, 40);
    if (ev.ti) e.ti = Math.round(ev.ti);
    if (ev.to) e.to = Math.round(ev.to);
    if (ev.win) {
      e.win = true;
      c.winner = e.e;
    }
    if (ev.g) e.g = true;
    // Our own model's confidence in its best guess, 0-1 (not the guess itself).
    // Its top class was "not one of our products" (a flag, not a product name).
    if (ev.go) e.go = true;
    if (typeof ev.gp === 'number' && Number.isFinite(ev.gp)) e.gp = Math.round(ev.gp * 100) / 100;
    const cid = c.req?.customerId;
    if (cid) e.c = String(cid);
    const doc = docFor(day);
    if (doc.events.length < MAX_EVENTS) doc.events.push(e);
    else {
      // Past the day's cap: keep counting per feature + engine so totals stay right.
      doc.overflow += 1;
      const key = `${e.f}|${e.e}|${e.ok ? 1 : 0}`;
      doc.extra[key] = (doc.extra[key] || 0) + 1;
    }
    dirty.add(day);
    schedule();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[ai-usage] not recorded:', err?.message || err);
  }
}

function schedule() {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setTimeout(() => {
    timer = null;
    flushAiUsage();
  }, FLUSH_MS);
  timer.unref?.();
}

/** Save the changed days now (also called on shutdown). */
export function flushAiUsage() {
  for (const day of dirty) {
    const doc = live.get(day);
    if (doc) putOpsSoft('aiUsage', day, doc);
  }
  dirty.clear();
  // Only today and yesterday stay in the write cache.
  const today = todayISO();
  for (const day of live.keys()) if (day < addDaysISO(today, -1)) live.delete(day);
}

/** Delete days older than KEEP_DAYS. Run daily. */
export async function pruneAiUsage(now = Date.now()) {
  const oldest = addDaysISO(todayISO(now), -KEEP_DAYS);
  for (const d of listOps('aiUsage')) {
    if (d.id < oldest) await removeOps('aiUsage', d.id).catch(() => {});
  }
}

/** All recorded events between two IST dates (inclusive), plus the counted-only overflow. */
export function eventsBetween(from, to) {
  const out = [];
  const overflow = [];
  const days = new Map(listOps('aiUsage').map((d) => [d.id, d]));
  for (const [day, doc] of live) days.set(day, doc);
  for (const [day, doc] of days) {
    if (day < from || day > to) continue;
    out.push(...(doc.events || []));
    if (doc.overflow) overflow.push({ day, n: doc.overflow, extra: doc.extra || {} });
  }
  out.sort((a, b) => a.t - b.t);
  return { events: out, overflow };
}

// ---- what Groq's own headers say about the key's allowance (latest reply wins) ----
let limits = null;

/** Read x-ratelimit-* headers from a provider reply. */
export function noteLimits(provider, headers) {
  try {
    const h = (n) => headers?.get?.(n);
    const lim = h('x-ratelimit-limit-requests');
    if (lim == null) return;
    limits = {
      provider,
      at: Date.now(),
      requestsPerDay: Number(lim) || null,
      requestsLeft: Number(h('x-ratelimit-remaining-requests')) || 0,
      tokensPerMinute: Number(h('x-ratelimit-limit-tokens')) || null,
      tokensLeft: Number(h('x-ratelimit-remaining-tokens')) || 0,
      requestsResetIn: h('x-ratelimit-reset-requests') || null,
    };
  } catch {
    /* never mind */
  }
}

export const latestLimits = () => (limits ? { ...limits } : null);

/** Test helper. */
export function __resetAiUsage() {
  live.clear();
  dirty.clear();
  limits = null;
  if (timer) clearTimeout(timer);
  timer = null;
}
