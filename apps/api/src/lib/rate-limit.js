/**
 * Fixed-window rate limiting, in memory.
 *
 * Why this exists: without it the OTP flow is an account-takeover path. `verifyOtp` allows three
 * guesses, but `setOtp` resets the counter to zero on every new request and nothing limited how
 * often you could ask for a new code — so an attacker gets three fresh guesses per request, for as
 * many requests as they like, against a six-digit space.
 *
 * It is also the only thing standing between a live MSG91 account and toll fraud: every unthrottled
 * `/otp/request` sends a real SMS that costs real money.
 *
 * In memory rather than Redis because every other piece of per-user state in this service
 * (sessions, carts, OTPs, the order-number sequence) already lives in one process's memory. That is
 * a deliberate, documented constraint, not an oversight — but it does mean THIS LIMITER ONLY HOLDS
 * WHILE THERE IS ONE PROCESS. The day a second replica is added, every limit here silently doubles
 * and this must move to a shared store.
 */
import { fail } from '../http.js';
import { takeRateBucket } from '../persistence.js';
import { clientIp, ipBucket } from './edge.js';

/** key -> { count, resetAt }. Swept periodically so a flood of unique keys cannot grow it forever. */
const buckets = new Map();

const SWEEP_MS = 60_000;
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (now > b.resetAt) buckets.delete(k);
}, SWEEP_MS);
// Never hold the process open just to sweep a cache.
sweeper.unref?.();

/** Exposed for tests, which need a clean slate between cases. */
export function resetRateLimits() {
  buckets.clear();
}

/**
 * @param {object} opts
 * @param {number} opts.windowMs        length of the window
 * @param {number} opts.max             requests allowed per key per window
 * @param {(req: any) => string} opts.key  what to count by — IP, mobile number, or both
 * @param {string} [opts.code]          error code returned to the client
 * @param {string} [opts.message]       human-readable message
 * @param {boolean} [opts.enabled]      off under NODE_ENV=test so the suite can cycle OTPs freely;
 *                                      its own tests pass `enabled: true` to exercise the logic.
 * @param {boolean} [opts.shared]       count in the SHARED store (slice 7) so the limit holds across
 *                                      instances, not per-process. Falls back to the in-memory
 *                                      bucket when there is no database. Use only for keys whose
 *                                      looseness behind a load balancer actually matters (the
 *                                      per-mobile login-code rate) — it adds a DB write per hit.
 */
export function rateLimit({
  windowMs,
  max,
  key,
  code = 'RATE_LIMITED',
  message,
  enabled = process.env.NODE_ENV !== 'test',
  shared = false,
}) {
  // Take one hit of the in-memory window. Returns the over-limit retry-after (seconds) or null.
  const takeLocal = (k) => {
    const now = Date.now();
    let b = buckets.get(k);
    if (!b || now > b.resetAt) {
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(k, b);
    }
    b.count += 1;
    return b.count > max ? Math.max(1, Math.ceil((b.resetAt - now) / 1000)) : null;
  };
  const tooMany = (res, retryAfter, next) => {
    res.setHeader('Retry-After', String(retryAfter));
    return next(
      fail(429, code, message || 'Too many requests. Please wait a moment and try again.', {
        retryAfterSeconds: String(retryAfter),
      }),
    );
  };

  if (shared) {
    return async (req, res, next) => {
      if (!enabled) return next();
      let k;
      try {
        k = key(req);
      } catch {
        k = null;
      }
      if (!k) return next();
      const hit = await takeRateBucket(k, windowMs);
      if (hit === null) {
        // No database (single server / local / tests): the in-memory window is correct.
        const retryAfter = takeLocal(k);
        return retryAfter ? tooMany(res, retryAfter, next) : next();
      }
      if (hit.count > max)
        return tooMany(res, Math.max(1, Math.ceil((hit.resetAt - Date.now()) / 1000)), next);
      return next();
    };
  }

  return (req, res, next) => {
    if (!enabled) return next();
    let k;
    try {
      k = key(req);
    } catch {
      k = null;
    }
    // A key we cannot compute (malformed body, say) is not a reason to reject the request —
    // validation will deal with it a moment later.
    if (!k) return next();
    const retryAfter = takeLocal(k);
    return retryAfter ? tooMany(res, retryAfter, next) : next();
  };
}

/**
 * Client address.
 *
 * Delegates to lib/edge.js, which prefers Cloudflare's CF-Connecting-IP on requests proven to have
 * come through the edge and otherwise falls back to `req.ip`. Keeping that logic there rather than
 * here is deliberate: trusting the header is only safe because of the origin lock that sits beside
 * it, and the two should not be able to drift apart.
 */
// Per /64 for IPv6 (review #24): one subscriber can rotate through billions of addresses.
export const ipOf = (req) => ipBucket(clientIp(req));

/**
 * Per-customer cap on the photo routes (8 MB bodies), applied BEFORE the body is parsed. The
 * global limiter is per IP and generous (600/min); without this, one signed-in number could have
 * the server read 8 MB bodies as fast as that allows. Only requests that carry a body count: reading
 * (GET/HEAD) is free. 30 in five minutes is far above any real use (a photo search, a complaint with
 * pictures) and tunable without a deploy.
 */
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const largeBodyLimit = (opts = {}) =>
  rateLimit({
    windowMs: 5 * 60 * 1000,
    max: Number(process.env.LARGE_BODY_PER_5MIN) || 30,
    key: (req) => (req.customerId && !READS.has(req.method) ? `big:${req.customerId}` : null),
    message: 'Too many uploads. Please wait a few minutes and try again.',
    ...opts,
  });
