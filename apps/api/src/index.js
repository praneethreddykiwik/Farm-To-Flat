/**
 * Farm-to-Flat API. Base path /api/v1. The frozen contract is docs/api-contract.md; a working
 * reference lives in apps/customer/src/api/mock/server.js.
 *
 * This build implements the FULL customer contract (auth, profile, addresses, catalog, cart,
 * windows, the order transaction, wallet, payments, devices, AI passthrough) over an in-memory
 * store, PLUS the operator/admin surface (Tharun). It is a drop-in for the app's mock: point the
 * app at it with EXPO_PUBLIC_USE_MOCKS=0 and EXPO_PUBLIC_API_URL. Prisma/Postgres + Adnan's real
 * auth/payments swap in behind store.js / customer-store.js without route changes.
 */
// FIRST, before anything else is imported: Sentry patches http/express at require time, so
// initialising it after those modules load means its auto-instrumentation never attaches.
import { initSentry, flushSentry, reportError, sentryEnabled } from './lib/sentry.js';
import { razorpayMode, webhookEnabled } from './lib/razorpay.js';

initSentry();

import './load-env.js'; // load apps/api/.env before anything reads process.env
import { timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';

import { ApiError } from './http.js';
import { requireAuth } from './routes/require-auth.js';
import {
  disablePersistence,
  enablePersistence,
  isPersistenceEnabled,
  loadAll,
  loadTransactional,
  persistEnabled,
  drainPersistence,
  writeBacklog,
} from './persistence.js';
import { replaceKnowledgeOverrides, setKnowledgeTableReady } from './lib/knowledge.js';
import { demandDb } from './demand-db.js';
import { hydrateDemand } from './demand-store.js';
import { subscriptionsDb } from './subscriptions-db.js';
import { hydrateSubscriptions, markBoxDeliveredByOrder } from './subscription-store.js';
import { hydrate, hydrateOrders, enableOrderPersistence, onOrderDelivered } from './store.js';
import { startSubscriptionCycle } from './lib/subscription-cycle.js';
import { IS_PROD } from './lib/env.js';
import { hydrateStaff } from './access-store.js';
import { isLeader, releaseLeadership, startLeaderLease } from './lib/leader.js';
import { hydrateCustomerData, mergeMealLogBackups } from './customer-store.js';
import { checkMissingTables, lastSchemaCheck } from './lib/schema-check.js';

// public
import { authRouter } from './routes/auth.js';
import { appVersionRouter } from './routes/app-version.js';
import { catalogRouter } from './routes/catalog.js';
import { communitiesRouter, windowsRouter } from './routes/communities.js';
import { couponsRouter } from './routes/coupons.js';
// authenticated (customer contract)
import { meRouter, addressesRouter } from './routes/me.js';
import { cartRouter } from './routes/cart.js';
import { customerOrdersRouter } from './routes/customer-orders.js';
import { standingOrdersRouter } from './routes/standing-orders.js';
import { walletRouter, paymentsRouter } from './routes/wallet.js';
import { razorpayWebhookRouter } from './routes/razorpay-webhook.js';
import { mediaRouter } from './routes/media.js';
import { imgRouter } from './routes/img.js';
import { devicesRouter } from './routes/devices.js';
import { notificationsRouter } from './routes/notifications.js';
import { aiRouter } from './routes/ai.js';
import { aiFeature, flushAiUsage, pruneAiUsage, withAi } from './lib/ai-usage.js';
import { warmLensModel } from './lib/lens-model.js';
import { lensServiceUrl, pingLensService } from './lib/lens-client.js';
import { hydrateMicrogreensAdmin } from './microgreens-admin-store.js';
import { mealsRouter } from './routes/meals.js';
import { demandRouter } from './routes/demand.js';
import { subscriptionsRouter } from './routes/subscriptions.js';
import { growerRouter } from './routes/grower.js';
import { growthRouter } from './routes/growth.js';
import { eventsRouter, linksRouter } from './routes/events.js';
import { nudgesRouter } from './routes/nudges.js';
// Side-effect import: starts the 10-minute gateway reconciliation pass. The third leg, after the
// client callback and the webhook — the one that notices when neither of those happened.
import './lib/reconcile.js';
// admin (operator)
import { adminAuth, adminAuthorize } from './routes/admin/auth.js';
import { viewerMask } from './lib/viewer-mask.js';
import { adminProductsRouter } from './routes/admin/products.js';
import { adminCommunitiesRouter } from './routes/admin/communities.js';
import { adminDemandRouter } from './routes/admin/demand.js';
import { adminCustomersRouter } from './routes/admin/customers.js';
import { adminOrdersRouter } from './routes/admin/orders.js';
import { adminTrackerRouter } from './routes/admin/tracker.js';
import { adminMetricsRouter } from './routes/admin/metrics.js';
import { adminAnalyticsRouter } from './routes/admin/analytics.js';
import { adminPaymentsRouter } from './routes/admin/payments.js';
import { adminAlertsRouter } from './routes/admin/alerts.js';
import { adminProcurementRouter } from './routes/admin/procurement.js';
import { adminAccessRouter } from './routes/admin/access.js';
import { adminAuthPublicRouter } from './routes/admin/auth-public.js';
import { adminOtpRouter } from './routes/admin/otp.js';
import { adminCouponsRouter } from './routes/admin/coupons.js';
import { supportRouter, adminSupportRouter } from './routes/support.js';
import { ticketsRouter, adminTicketsRouter } from './routes/tickets.js';
import { adminChargesRouter } from './routes/admin/charges.js';
import { adminEmailsRouter } from './routes/admin/admin-emails.js';
import { adminBusinessRouter } from './routes/admin/business.js';
import { adminAiUsageRouter } from './routes/admin/ai-usage.js';
import { adminLeaderboardRouter } from './routes/admin/leaderboard.js';
import { leaderboardRouter } from './routes/leaderboard.js';
import { startLeaderboardMonthEnd } from './lib/leaderboard.js';
import { adminBagsRouter } from './routes/admin/bags.js';
import { adminManageRouter } from './routes/admin/manage.js';
import { adminMicrogreensRouter } from './routes/admin/microgreens.js';
import { listOps, loadOps, startOpsRecheck } from './ops-store.js';
import { startDeletionSweep } from './lib/account-deletion.js';
import { startCutoffReminders } from './lib/reminders.js';
import { startStoreReviewSync } from './lib/store-reviews.js';
import { startMemoryLog } from './lib/memory-log.js';
import { describeAi } from './lib/ai-providers.js';
const IS_TEST_ENV = process.env.NODE_ENV === 'test';
import { accessRouter } from './routes/access.js';
import { ipOf, largeBodyLimit, rateLimit } from './lib/rate-limit.js';
import { requireCloudflare, originLockEnabled } from './lib/edge.js';
import { degradedGuard, masterDataProblem } from './lib/degraded.js';

// A microgreens box order, once delivered at the door, marks its box Delivered on the subscription
// tracker. Wired here (not inside store.js) to keep store.js from importing subscription-store back
// into a cycle. Registered at module load so it holds in tests too, where index.js is imported.
onOrderDelivered(markBoxDeliveredByOrder);

const app = express();
app.disable('x-powered-by');
// Render terminates TLS at a proxy, so without this every request reports the proxy's address and
// any per-IP limit would apply to all users at once. One hop.
app.set('trust proxy', 1);
// Before anything else, including the webhook: with Cloudflare in front, a request that reaches
// this process without passing the edge has skipped every WAF, bot and rate-limit rule there, and
// the Render hostname is public. No-op until ORIGIN_SHARED_SECRET is set. See lib/edge.js.
app.use(requireCloudflare);
app.use(helmet());
// CORS: in production, lock to an allowlist — set CORS_ORIGIN to a comma-separated list of the
// admin/site origins (e.g. "https://admin.farmtoflat.in"). When unset (local dev) it reflects any
// origin so the local admin panel and tools work without configuration.
const corsOrigins = (process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
// Fail CLOSED in production: if CORS_ORIGIN is missing we deny cross-origin rather than reflecting any
// origin (which would let any site call the API with credentials). Reflect-any stays for local dev only.
if (IS_PROD && !corsOrigins.length) {
  console.error('[cors] CORS_ORIGIN is not set in production — denying all cross-origin requests.');
}
app.use(
  cors(
    corsOrigins.length
      ? { origin: corsOrigins, credentials: true }
      : IS_PROD
        ? { origin: false } // production + no allowlist → deny cross-origin
        : {}, // dev → reflect any origin
  ),
);
const v1 = '/api/v1';

// The whole of /api/v1 refuses while the database is gone. See lib/degraded.js for why that is
// better than serving the seed catalogue and taking payments for orders we cannot keep.
app.use(
  v1,
  degradedGuard(() => persistEnabled, isPersistenceEnabled),
);

/**
 * API answers are never cacheable by the client, and this is not a micro-optimisation.
 *
 * Express sends an ETag and no Cache-Control. That combination lets a client apply HEURISTIC
 * freshness — reuse a stored response without asking us at all — and Android's HTTP stack does.
 * The consequence was not subtle. While the database was unavailable the API answered out of the
 * seed; phones stored THAT; and they went on showing it after the database came back. Three
 * communities instead of eight, the wrong product photographs, an empty non-veg section — against
 * a server that was by then returning the right answers to anyone who asked it fresh. Clearing the
 * app's data fixed it instantly, which is what proved where the stale copy was living.
 *
 * A catalogue, a basket and an order list are all things the customer has to see as they are now.
 * None of them is worth a millisecond of staleness, let alone a day of it.
 *
 * /media is exempt on purpose: those are immutable token-addressed objects whose whole point is
 * to be cached.
 */
app.use(v1, (req, res, next) => {
  if (!req.path.startsWith('/media') && !req.path.startsWith('/img'))
    res.set('Cache-Control', 'no-store');
  next();
});

// BEFORE express.json, and deliberately so: the Razorpay webhook authenticates by HMAC over the
// exact bytes it sent, and a parsed-then-reserialised body hashes differently. It also sits outside
// requireAuth below — Razorpay holds no bearer token, the signature is the credential.
// Its own per-IP limit, since it is mounted before the global one and reads + HMACs a 1 MB body
// (16 Dec 2026): Razorpay sends a handful of events, never a flood, so a tight cap is safe.
app.use(
  `${v1}/webhooks`,
  rateLimit({
    windowMs: 60 * 1000,
    max: Number(process.env.WEBHOOK_RATE_LIMIT_PER_MIN) || 120,
    key: (req) => `wh:${ipOf(req)}`,
  }),
  razorpayWebhookRouter,
);

// A ceiling on everything, so one host cannot simply flood the service. Set well above real use:
// behind carrier-grade NAT a single IP can be very many genuine customers, and throttling them to
// protect against a flood would be the worse failure. A blunt instrument, not a usage quota.
//
// BEFORE the body parsers (review #26, 21 Nov 2026). It used to sit after them, so a flood was
// refused only once each request's body had already been read and parsed — the limiter protected
// everything except the expensive part.
app.use(
  v1,
  rateLimit({
    windowMs: 60 * 1000,
    // Tunable without a deploy: ops may need to raise it for a known burst (a campaign, a load
    // test) or lower it under attack.
    max: Number(process.env.RATE_LIMIT_PER_MIN) || 600,
    key: (req) => `all:${ipOf(req)}`,
  }),
);

/**
 * Body size, by route (review #26, 21 Nov 2026).
 *
 * Every request used to be parsed with an 8 MB limit before anyone was authenticated, so anybody
 * could make the server read and JSON-parse megabytes per request. Now:
 *   - 32 KB for everything by default — no ordinary request comes near it;
 *   - 8 MB only on the routes that carry a base64 photograph, and only AFTER the caller has signed
 *     in (the auth check is repeated in front of the parser so a stranger's body is never read);
 *   - 1 MB for a saved meal plan (the route itself caps it at 600 KB) and, after admin sign-in,
 *     for the operator console, whose bulk actions are the one place a large-but-legitimate body
 *     is plausible and whose callers are staff.
 * The default parser skips the routes below; each gets its own parser further down, after auth.
 * Case-insensitive, because Express routing is.
 */
const json32k = express.json({ limit: '32kb' });
const json1mb = express.json({ limit: '1mb' });
const json8mb = express.json({ limit: '8mb' });
const LATE_BODY = [
  /^\/api\/v1\/ai\/identify(\/|$)/i,
  /^\/api\/v1\/meals\/log(\/|$)/i,
  /^\/api\/v1\/meals\/plan(\/|$)/i,
  /^\/api\/v1\/meals\/[^/]+\/photo(\/|$)/i,
  /^\/api\/v1\/orders\/[^/]+\/issue(\/|$)/i,
  // The whole console except its sign-in routes, which stay at 32 KB: they are public.
  /^\/api\/v1\/admin\/(?!auth(\/|$))/i,
];
app.use((req, res, next) =>
  LATE_BODY.some((r) => r.test(req.path)) ? next() : json32k(req, res, next),
);
// Request logging. Credentials are REDACTED: pino-http logs every request header by default, so
// customer Bearer tokens and the admin token were being written into the host's log retention.
if (process.env.NODE_ENV !== 'test')
  app.use(
    pinoHttp({
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers["x-admin-token"]',
          'req.headers["x-admin-session"]',
          'req.headers.cookie',
          'res.headers["set-cookie"]',
        ],
        censor: '[redacted]',
      },
      // The query string is dropped from the log line. The operator console searches customers
      // by mobile number (`/admin/customers?q=98…`), and pino logs the URL and parsed query of
      // every request, so those numbers were landing in the host's logs. The path is enough to
      // trace a request; what was searched for is not ours to keep there.
      serializers: {
        req: (req) => ({ ...req, url: String(req.url || '').split('?')[0], query: undefined }),
      },
    }),
  );

/**
 * Liveness AND data-source check — the platform's health probe points here.
 *
 * Answering a plain "ok" was how a broken deploy went unnoticed. When boot hydration fails the API
 * deliberately still starts, serving the in-memory DEMO SEED with persistence switched off, so that
 * a database blip does not take the app down entirely. The cost of that choice is that the failure
 * is invisible: the process boots, answers every route, and returns demo products and communities
 * as if they were real. One unmigrated column did exactly this in production and nothing flagged it.
 *
 * So a process that was GIVEN a database and is not using it reports 503. Render then refuses to
 * promote that deploy and keeps the last good one serving, which is the outcome we want: a schema
 * change that outruns its migration fails loudly at the door instead of quietly swapping live data
 * for demo data.
 *
 * A process with no DATABASE_URL at all — local dev, tests — is not degraded. It was never meant to
 * have a database, and calling it unhealthy would just make the signal meaningless.
 */
/**
 * Flipped by the SIGTERM handler. A shutting-down process is not healthy: the load balancer should
 * stop sending it new work immediately, while it finishes what it already accepted.
 */
let shuttingDown = false;
export const markShuttingDown = () => {
  shuttingDown = true;
};

/**
 * Is this /health caller allowed the operational details (review #31, 21 Nov 2026)?
 *
 * The probe is public — Render reads it, and so can anyone. Status and commit stay public: they are
 * what a dashboard and a deploy check need. But payment mode, whether the webhook can verify and
 * whether the origin lock is on are a map for someone probing the payment path, so they now come
 * back only to a caller that sends `x-health-token` matching HEALTH_TOKEN. With HEALTH_TOKEN unset,
 * nobody gets them; the same facts stay available to an admin at /admin/payments-status.
 */
function healthDetailsAllowed(req) {
  const want = (process.env.HEALTH_TOKEN || '').trim();
  if (!want) return false;
  const got = Buffer.from(String(req.header('x-health-token') || ''), 'utf8');
  const exp = Buffer.from(want, 'utf8');
  return got.length === exp.length && timingSafeEqual(got, exp);
}

// Supabase regions we might run in, by the code embedded in the pooler hostname.
const DB_REGIONS = {
  'ap-south-1': 'Mumbai',
  'ap-northeast-1': 'Tokyo',
  'ap-southeast-1': 'Singapore',
  'ap-southeast-2': 'Sydney',
  'us-east-1': 'N. Virginia',
  'us-west-1': 'N. California',
  'eu-west-1': 'Ireland',
  'eu-central-1': 'Frankfurt',
};
/**
 * Which Supabase database THIS running process is actually connected to, parsed from the live
 * DATABASE_URL (falling back to SUPABASE_URL). This reflects the connection the process booted with,
 * so it answers "did the env change take effect, and are we on Mumbai or Tokyo?" without touching
 * either database. The region is embedded in the public pooler hostname and is not a credential, so
 * it is safe to show; the identifying project ref is masked, and the password is never read.
 *
 * @returns {{ region: string|null, regionName: string|null, maskRef: string|null }}
 */
function dbIdentity() {
  const url = process.env.DATABASE_URL || process.env.SUPABASE_URL || '';
  const region = (url.match(/aws-\d+-([a-z]{2}-[a-z]+-\d+)\.pooler\.supabase\.com/) || [])[1] || null;
  // The project ref is the pooled user `postgres.<ref>` or the `<ref>.supabase.co` subdomain — never
  // the password, which sits after the `:` and is not captured here.
  const ref =
    (url.match(/postgres\.([a-z0-9]{16,})(?::|@)/) || [])[1] ||
    (url.match(/https?:\/\/([a-z0-9]{16,})\.supabase\.co/) || [])[1] ||
    null;
  return {
    region,
    regionName: region ? DB_REGIONS[region] || region : null,
    maskRef: ref ? `${ref.slice(0, 4)}…${ref.slice(-3)}` : null,
  };
}

app.get('/health', async (req, res) => {
  const degraded = (persistEnabled && !isPersistenceEnabled()) || shuttingDown;
  const details = healthDetailsAllowed(req);
  const db = dbIdentity();
  // On-demand only (/health?lens=1): the API pings the lens service so the API→lens link can be
  // confirmed with one curl. Kept off the default probe so Render's frequent health check never waits
  // on a network call. The target is the fixed LENS_SERVICE_URL, not caller-supplied.
  const wantLens = req.query.lens != null && !['0', 'false', ''].includes(String(req.query.lens));
  const lens = wantLens ? await pingLensService() : null;
  // Which expected tables are missing (the manual-migration guardrail). Cached from the boot check by
  // default — reading it costs nothing. `/health?tables=1` forces a fresh read, but only for a caller
  // the HEALTH_TOKEN already trusts (details), so an unauthenticated probe can never trigger the query.
  const wantTables =
    req.query.tables != null && !['0', 'false', ''].includes(String(req.query.tables));
  const schema = details && wantTables ? await checkMissingTables() : lastSchemaCheck();
  res.status(degraded ? 503 : 200).json({
    ok: !degraded,
    ...(shuttingDown ? { shuttingDown: true } : {}),
    service: 'f2f-api',
    // Named rather than boolean so the answer is readable straight from a curl or a dashboard.
    data: !persistEnabled
      ? 'in-memory'
      : degraded
        ? 'in-memory seed (DATABASE UNAVAILABLE)'
        : 'database',
    // WHICH COMMIT IS ACTUALLY SERVING. Render sets RENDER_GIT_COMMIT and RENDER_GIT_BRANCH on
    // every deploy. Without them echoed here there is no way to tell a deployed fix from an
    // undeployed one from the outside — which is exactly how the API sat 56 commits behind `main`
    // for ten days while the fixes were being merged and verified against it.
    // Whether error reporting is actually ON in THIS process. A DSN set in the dashboard but not
    // yet picked up by the running process looks identical from outside, and "we have Sentry" is
    // worth nothing if the process that would report never initialised it.
    //
    // Which Razorpay account is actually serving, and whether the webhook can verify — "are we on
    // live keys?" is the single most important operational fact once real money is involved.
    // Whether the origin is refusing traffic that bypassed Cloudflare: reported because the whole
    // point of the lock is that it fails invisibly when it is off. All three behind HEALTH_TOKEN
    // (healthDetailsAllowed above).
    ...(details
      ? {
          sentry: sentryEnabled,
          payments: { mode: razorpayMode(), webhook: webhookEnabled },
          originLock: originLockEnabled(),
          dbProject: db.maskRef,
          // Manual-migration guardrail: empty array = every expected table present. checked:false
          // means the catalogue could not be read (no DB / unreachable), not that nothing is missing.
          schema: { checked: schema.checked, missingTables: schema.missing },
        }
      : {}),
    // Which region's database this process is actually connected to — the fast, safe answer to
    // "are we on Mumbai or Tokyo?" without touching either database. The region is embedded in the
    // public pooler hostname and is not a credential; the identifying project ref is masked and
    // behind HEALTH_TOKEN (dbProject above). null means no DATABASE_URL (in-memory / local).
    dbRegion: db.region,
    dbRegionName: db.regionName,
    // Only present with ?lens=1: whether this API can reach the Drishti lens service right now
    // ({ configured:false } = none set, so the model runs in-process). See lib/lens-client.js.
    ...(lens ? { lens } : {}),
    // Writes waiting for the database (review #12). Above zero means the database refused some
    // writes and they are being retried; it should drain back to 0 on its own within minutes.
    // Public on purpose: it is a count, and it is what an uptime monitor should alert on.
    unsavedWrites: writeBacklog().pending,
    commit: process.env.RENDER_GIT_COMMIT?.slice(0, 8) || 'unknown',
    branch: process.env.RENDER_GIT_BRANCH || 'unknown',
    ts: Date.now(),
  });
});

// ── public ──────────────────────────────────────────────────────────────────
// (The global rate limit now sits above the body parsers — see review #26 there.)

// Private media, authenticated by the token in the path rather than by a header, because an
// <img> cannot send one. Public by necessity, unguessable by construction. See routes/media.js.
app.use(`${v1}/media`, mediaRouter);
app.use(`${v1}/img`, imgRouter); // public product-image proxy — see routes/img.js (ISP hijacks supabase.co)
app.use(`${v1}/app`, appVersionRouter); // minimum app version (review #45)
app.use(`${v1}/auth`, authRouter);
app.use(`${v1}/catalog`, catalogRouter);
app.use(`${v1}/communities`, communitiesRouter);
app.use(`${v1}/delivery-windows`, windowsRouter);
app.use(`${v1}/coupons`, couponsRouter);
app.use(`${v1}/support/tickets`, requireAuth, ticketsRouter); // before /support: signed-in only
app.use(`${v1}/support`, supportRouter);
app.use(`${v1}/access`, requireAuth, accessRouter); // authenticated: resolves the caller's OWN number only

// ── authenticated customer contract ───────────────────────────────────────────
// The large-body routes (LATE_BODY above): signed in first, then parsed. requireAuth runs again in
// the router mount below; it is a map lookup, and repeating it keeps each router self-contained.
// One bucket per customer across the photo routes, counted before the body is read. The meal plan
// (1 MB of text, saved after every edit) is left out: a busy planning session must not use up the
// allowance a photo search needs.
const bigBody = largeBodyLimit();
app.use(`${v1}/ai/identify`, requireAuth, bigBody, json8mb);
app.use(`${v1}/meals/log`, requireAuth, bigBody, json8mb);
app.use(`${v1}/meals/plan`, requireAuth, json1mb);
app.use(`${v1}/meals/:id/photo`, requireAuth, bigBody, json8mb);
app.use(`${v1}/orders/:id/issue`, requireAuth, bigBody, json8mb);
app.use(`${v1}/me`, requireAuth, meRouter);
app.use(`${v1}/addresses`, requireAuth, addressesRouter);
app.use(`${v1}/cart`, requireAuth, cartRouter);
app.use(`${v1}/orders`, requireAuth, customerOrdersRouter);
app.use(`${v1}/standing-orders`, requireAuth, standingOrdersRouter);
app.use(`${v1}/wallet`, requireAuth, walletRouter);
app.use(`${v1}/payments`, requireAuth, paymentsRouter);
app.use(`${v1}/devices`, requireAuth, devicesRouter);
app.use(`${v1}/notifications`, requireAuth, notificationsRouter);
const aiTagByPath = (req, res, next) =>
  withAi(
    /^\/identify/.test(req.path) ? 'lens' : /^\/plan/.test(req.path) ? 'planner' : 'other',
    req,
    next,
  );
// Every AI call made while answering is tagged with its feature for the admin's AI usage page
// (lib/ai-usage.js). After requireAuth and body parsing, so the customer id is known.
app.use(`${v1}/ai`, requireAuth, aiTagByPath, aiRouter);
app.use(`${v1}/meals`, requireAuth, aiFeature('calories'), mealsRouter);
app.use(`${v1}/demand`, requireAuth, demandRouter);
app.use(`${v1}/subscriptions`, requireAuth, subscriptionsRouter); // microgreens weekly subscriptions (M1–M8)
app.use(`${v1}/grower`, requireAuth, growerRouter); // microgreens grower app (M15–M18); GROWER role only
app.use(`${v1}/growth`, requireAuth, growthRouter);
app.use(`${v1}/leaderboard`, requireAuth, leaderboardRouter);
app.use(`${v1}/events`, requireAuth, eventsRouter);
app.use(`${v1}/nudges`, requireAuth, nudgesRouter); // the caller's own offer, reminders, tomorrow's basket
// public: anonymous scan counts for /go links — a phone opens a link a few times at most, so a tight
// per-IP ceiling keeps the counts honest without touching real use.
app.use(
  `${v1}/links`,
  rateLimit({ windowMs: 60 * 1000, max: 20, key: (req) => `links:${ipOf(req)}` }),
  linksRouter,
);

// ── admin (operator panel) ─────────────────────────────────────────────────
// Sign-in FIRST, and deliberately outside the authenticated router below: these are the routes you
// call when you do not yet have a credential. Mounted on the more specific path, so Express reaches
// them before /admin's adminAuth ever runs.
app.use(`${v1}/admin/auth`, adminAuthPublicRouter);

const admin = express.Router();
admin.use(adminAuth);
admin.use(adminAuthorize); // per-route role check — any staff is NOT full admin
// View only (the launch agency): every answer leaves with names, numbers and flats hidden.
admin.use(viewerMask);
// Bodies are read only once the operator is known (review #26): 8 MB for a product photograph,
// 1 MB for everything else in the console.
admin.use('/products/upload-image', json8mb);
// WP-3: the driver's photo of the bag left at the door.
admin.use('/orders/:id/deliver', json8mb);
admin.use('/orders/harvest', json8mb); // WP-13: the harvest batch photo
admin.use(json1mb);
admin.use(adminProductsRouter);
admin.use(adminCommunitiesRouter);
admin.use(adminDemandRouter);
admin.use(adminCustomersRouter);
admin.use(adminTrackerRouter); // before the orders router: /orders/harvest is not an order id
admin.use(adminOrdersRouter);
admin.use(adminMetricsRouter);
admin.use(adminAnalyticsRouter);
admin.use(adminPaymentsRouter);
admin.use(adminAlertsRouter);
admin.use(adminProcurementRouter);
admin.use(adminAccessRouter);
admin.use(adminOtpRouter);
admin.use(adminCouponsRouter);
admin.use(adminSupportRouter);
admin.use(adminChargesRouter);
admin.use(adminEmailsRouter);
admin.use(adminBusinessRouter);
admin.use(adminAiUsageRouter);
admin.use(adminLeaderboardRouter);
admin.use(adminBagsRouter);
admin.use(adminManageRouter);
admin.use(adminMicrogreensRouter); // microgreens setup: packs/prices (M2), settings (M3)
admin.use(adminTicketsRouter);
app.use(`${v1}/admin`, admin);

// Unknown route → 404 (was 501 NOT_IMPLEMENTED, which reads as a server fault to clients/monitors).
app.use(v1, (req, res) =>
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` },
  }),
);

// ── error handler — contract shape, never a stack trace ──────────────────────
/** @type {import('express').ErrorRequestHandler} */
app.use((err, req, res, _next) => {
  if (err instanceof ApiError) {
    return res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    });
  }
  // Body-parser failures are the caller's fault, not ours: say so with the right status instead of
  // a 500 (a 9 MB upload and `{bad json` both used to come back as INTERNAL).
  if (err?.type === 'entity.too.large')
    return res
      .status(413)
      .json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } });
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400))
    return res
      .status(400)
      .json({ error: { code: 'BAD_JSON', message: 'Request body is not valid JSON.' } });
  req.log?.error?.(err);
  // Everything above is an expected outcome with a contract. Reaching here is not: it is a bug we
  // did not know about, which is exactly and only what is worth reporting. Tagged with the route
  // rather than the URL, because a URL carries ids and a route does not.
  reportError(err, { route: `${req.method} ${req.route?.path || req.path}` });
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
});

// Process-level safety net. Node 22 terminates on an unhandled rejection; without these, a failed
// fire-and-forget push (Expo unreachable) or a lost DB connection outside a request took the whole
// API down and dropped every in-memory session. Log loudly, keep serving; exit only on a genuinely
// unknown state (uncaught exception), where the host restarts us.
process.on('unhandledRejection', (/** @type {any} */ reason) => {
  reportError(reason, { kind: 'unhandledRejection' });
  // eslint-disable-next-line no-console
  console.error('[fatal-avoided] unhandled rejection:', reason?.stack || reason);
});
process.on('uncaughtException', (err) => {
  reportError(err, { kind: 'uncaughtException' });
  // eslint-disable-next-line no-console
  console.error('[fatal] uncaught exception, exiting for a clean restart:', err?.stack || err);
  // Give the report a moment to leave. This is the one crash you most want to see, and exiting
  // 100ms later would usually lose it.
  flushSentry(1500).finally(() => setTimeout(() => process.exit(1), 100).unref());
});

const PORT = Number(process.env.PORT || 4000);
const HOST = process.env.HOST || '0.0.0.0';

/** Load master data from Supabase into the in-memory cache before serving (source of truth). */
/** One attempt at filling the in-memory cache from the database. Throws if anything fails. */
async function hydrateOnce() {
  const data = await loadAll(); // master data first (communities needed to enrich addresses)
  // A SUCCESSFUL BUT EMPTY LOAD IS NOT A SUCCESS.
  //
  // loadAll throws when a query fails, so a refused connection is caught. What it cannot tell you
  // is that it reached a database and found nothing — a blank schema, the wrong DATABASE_URL, a
  // restore that has not finished. In that case hydrate() would replace the catalogue with nothing
  // and KEEP the seed categories (it only overwrites a list it is given a non-empty one for), and
  // the service would report itself healthy while serving a shop that is part seed and part void.
  //
  // A live grocery API with no products or no communities is not a state worth serving. Treating
  // it as a failed hydration routes it into the same path as a refused connection: refuse traffic,
  // say so, and keep retrying until the database has something real in it.
  const problem = masterDataProblem(data);
  if (problem) throw new Error(problem);
  hydrate(data);
  // The operator's product-page text. `null` means the table does not exist yet: keep serving the
  // built-in text, and let the admin console say so when someone tries to save.
  replaceKnowledgeOverrides(data.productKnowledge || []);
  setKnowledgeTableReady(data.productKnowledge !== null);
  // Community locations and expansion demand: three optional tables, each read defensively. After
  // hydrate() on purpose — that replaced the community list, and the saved locations have to be
  // laid back over the new one. A missing table leaves that feature unable to save, and says so.
  hydrateDemand(await demandDb.loadAll());
  // Microgreens subscriptions: one optional table (subscriptions-db.js), read defensively. A missing
  // table leaves the store empty and dormant until the owner runs its SETUP_SQL — it never blocks boot.
  hydrateSubscriptions(await subscriptionsDb.loadAll());
  // Promoters, referrals, waitlist, reviews, expenses, wastage… (one optional table, ops-store.js).
  await loadOps();
  // If the table is not there yet, keep looking — creating it then needs no restart.
  startOpsRecheck();
  // Microgreens admin edits (prices, availability, M3 settings, green photos) are saved in OpsRecord;
  // lay them back over the code defaults now that loadOps() has run, so a restart no longer resets them.
  hydrateMicrogreensAdmin();
  hydrateStaff(data.staff);
  const tx = await loadTransactional();
  hydrateCustomerData(tx);
  // Meal logs saved only in the OpsRecord copy (the MealLog table missing or behind) come back too.
  mergeMealLogBackups(listOps('mealLog'));
  hydrateOrders(tx.orders);
  enableOrderPersistence(); // real orders now write through (import-time seed did not)
  // Read-only: do the cached wallet balances still match the ledger table? Reports, never fixes.
  void import('./lib/wallet-integrity.js').then((m) => m.runWalletIntegrityCheck());
  // From here this instance may run the scheduled jobs — if it holds the lease (review #14).
  startLeaderLease();
  // Timers start only now, once EVERYTHING is in memory. They used to start half-way through,
  // before customers and orders were loaded, so a slow or failed load could let the 5 PM reminder
  // or the deletion sweep run against a half-filled book (review #16, 21 Nov 2026). Both are
  // idempotent, so a rehydration after a failed boot does not start a second copy.
  if (!IS_TEST_ENV) {
    // Accounts whose 60-day deletion grace period has ended are erased by this hourly sweep.
    startDeletionSweep();
    // Cut-off reminders at 1, 5 and 8 PM, the WhatsApp last call, tomorrow's-basket push (admin).
    startCutoffReminders();
    // App Store and Google Play reviews, hourly. Does nothing for a store with no key.
    startStoreReviewSync();
    // Community leaderboard: last month's winners on the 1st (IST), waiting for approval.
    startLeaderboardMonthEnd(isLeader);
    // A log line of record counts and memory, so growth is visible before it is an outage.
    startMemoryLog();
    // Microgreens: turn each box due today into a prepaid delivery order (M13), hourly on the leader.
    startSubscriptionCycle();
  }
  return `Supabase (${data.products.length} products, ${tx.customers.length} customers, ${tx.orders.length} orders)`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Keep trying to reach the database, in the background, for as long as it takes.
 *
 * One failed attempt used to poison the process for its entire life: persistence was disabled and
 * the API served the SEED catalogue — 3 communities instead of 8, different product photographs,
 * the non-veg items missing entirely — until somebody noticed and redeployed. On a plan where the
 * instance sleeps and wakes by itself, that is not a rare event. Every wake is a fresh boot and a
 * fresh chance for a cold database to refuse the first connection, and a free-tier Postgres is
 * exactly the kind that refuses the first connection and accepts the second.
 *
 * So the instance now heals itself: it retries, and the moment the database answers it rehydrates
 * and switches persistence back on. Nobody has to be watching.
 */
async function retryHydrationForever() {
  let wait = 2000;
  for (;;) {
    await sleep(wait);
    wait = Math.min(wait * 2, 60000);
    try {
      const source = await hydrateOnce();
      enablePersistence(`database reachable again — ${source}`);
      return;
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(
        `[boot] rehydration attempt failed, retrying in ${wait / 1000}s:`,
        e?.message || e,
      );
    }
  }
}

async function boot() {
  let source = 'in-memory seed';
  if (persistEnabled) {
    // Three quick attempts before giving up on the fast path. A cold database usually answers on
    // the second; a single attempt is what turned a two-second hiccup into hours of wrong data.
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        source = await hydrateOnce();
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        // eslint-disable-next-line no-console
        console.error(`[boot] hydration attempt ${attempt}/3 failed:`, e?.message || e);
        if (attempt < 3) await sleep(attempt * 1500);
      }
    }
    if (lastErr) {
      // Serve nothing rather than the seed catalogue (see lib/degraded.js), and keep trying in the
      // background so the instance recovers without anyone redeploying it.
      disablePersistence('hydration failed; refusing to write seed data over the live database');
      retryHydrationForever();
    }
  }
  const server = app.listen(PORT, HOST, () => {
    // eslint-disable-next-line no-console
    console.log(`f2f-api listening on http://${HOST}:${PORT}  (data: ${source})`);
    // Loud warning on a production boot without the Cloudflare origin lock: in that state
    // requireCloudflare/clientIp are no-ops, so per-IP limits collapse onto the edge IP and the
    // Render host is reachable directly, bypassing the WAF. Mirrors the CORS fail-closed warning above.
    if (IS_PROD && !originLockEnabled())
      // eslint-disable-next-line no-console
      console.error(
        '[boot] WARNING: ORIGIN_SHARED_SECRET unset in production — origin lock OFF: per-IP rate limits mis-key and the origin is reachable directly. Set it and the matching Cloudflare header rule.',
      );
    // Manual-migration guardrail: tables are applied by hand (prisma/sql/*.sql), so a skipped step
    // leaves a feature silently dormant. Surface it loudly instead. Reads information_schema only;
    // never writes. Populates the cache /health?details reads. Fire-and-forget — never blocks boot.
    if (persistEnabled)
      void checkMissingTables().then((r) => {
        if (r.checked && r.missing.length)
          // eslint-disable-next-line no-console
          console.error(
            `[boot] WARNING: ${r.missing.length} expected table(s) missing — feature(s) dormant until their SQL is applied: ${r.missing.join(', ')}. Run the relevant prisma/sql/*.sql in Supabase, then prisma/sql/verify-tables.sql to confirm.`,
          );
      });
    // Which AI services this process can see, by name and model, never by key.
    // eslint-disable-next-line no-console
    console.log(describeAi());
    // Our photo model (Drishti) loads now, not on the first customer's photo. Off = nothing happens.
    // When a lens SERVICE is configured (Track C), the model runs there, not here — so this process
    // stays a thin client and never loads the 94 MB model at boot. It would still load lazily only if
    // the service became unreachable and the in-process fallback had to run.
    if (!lensServiceUrl())
      void warmLensModel().catch((e) =>
        console.warn('[lens-model] warm-up failed:', e?.message || e),
      );
    // AI usage records older than 60 days go; checked at start and once a day.
    void pruneAiUsage().catch(() => {});
    setInterval(() => void pruneAiUsage().catch(() => {}), 24 * 3600_000).unref();
  });

  // Explicit header / keep-alive timeouts tighten the slow-header (Slowloris) window beyond what
  // Cloudflare absorbs at the edge. requestTimeout is deliberately left at Node's generous default so
  // a slow 8 MB photo upload on a weak mobile link is not cut off; headersTimeout must exceed
  // keepAliveTimeout per Node.
  server.keepAliveTimeout = 15_000;
  server.headersTimeout = 30_000;

  /**
   * Shut down without dropping anything.
   *
   * Render sends SIGTERM on every deploy and waits a short grace period before SIGKILL. Until now
   * nothing listened, so the process died mid-flight: open requests were cut, and — the part that
   * actually costs money — writes that had been issued but not awaited went with it. Persistence is
   * write-behind (see persistence.js), so "the API said CAPTURED" and "the row reached Postgres"
   * are two different moments, and a deploy landing between them loses a wallet credit.
   *
   * So: stop accepting new connections, let the in-flight ones finish, give the write-behind queue
   * a moment to drain, then exit. Deploys happen many times a day; this is the difference between
   * that being routine and it being a lottery.
   */
  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    // eslint-disable-next-line no-console
    console.log(`[shutdown] ${signal} — finishing in-flight requests`);
    // Fail the health check immediately so the load balancer stops sending new work, even while
    // we are still serving what we already accepted.
    markShuttingDown();
    // Stop running scheduled jobs and hand them to the new instance now (review #14).
    void releaseLeadership();
    server.close(async () => {
      try {
        await flushSentry(2000);
        flushAiUsage();
        await drainPersistence(4000);
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error('[shutdown] drain failed', e?.message || e);
      }
      // eslint-disable-next-line no-console
      console.log('[shutdown] clean');
      process.exit(0);
    });
    // Render's grace period is finite; never hang past it and get SIGKILLed mid-write.
    setTimeout(() => {
      // eslint-disable-next-line no-console
      console.error('[shutdown] grace period expired, exiting anyway');
      process.exit(0);
    }, 12000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.env.NODE_ENV !== 'test') boot();

export { app };
