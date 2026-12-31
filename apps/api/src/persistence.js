/**
 * Supabase persistence for ALL data — master (catalog, communities, coupons, staff, settings) and
 * transactional (customers, addresses, orders, wallet, payments, sessions, devices, redemptions).
 *
 * Model chosen with the team: Supabase is the SOURCE OF TRUTH. On boot we load every table into the
 * in-memory store (store.js / customer-store.js / access-store.js); every write updates the cache
 * AND writes through to Supabase. On a single server the app therefore always reads current data and
 * it survives restarts. Reads stay synchronous, so routes and serializers are untouched.
 *
 * Disabled under NODE_ENV=test (the suite keeps its fast, offline in-memory path) or when no
 * DATABASE_URL is set (pure local demo). Writes are fire-and-forget with error logging so a slow DB
 * never blocks a response; the cache already reflects the change. Carts and OTPs stay ephemeral.
 */
import { reportError } from './lib/sentry.js';
import { prisma } from './db.js';

export const persistEnabled = process.env.NODE_ENV !== 'test' && !!process.env.DATABASE_URL;

const iso = (d) => (d && d.toISOString ? d.toISOString() : d);

// ── DB row → in-memory shape (must match what store.js / serialize.js expect) ──
const rowToCategory = (r) => ({ id: r.id, name: r.name, tint: r.tint, order: r.order });
const rowToProduct = (r) => ({
  id: r.id,
  category: r.categoryId,
  name: r.name,
  aliases: r.aliases || [],
  unit: r.unit,
  increment: Number(r.increment),
  pricePaise: r.pricePaise,
  costPaise: r.costPaise,
  dailyCap: r.dailyCap,
  bufferPct: r.bufferPct,
  farm: r.farm,
  image: r.image,
  blurhash: r.blurhash,
  variableWeight: r.variableWeight,
  diet: r.diet,
  isSeasonal: r.isSeasonal,
  isActive: r.isActive,
  availability: r.availability,
  createdAt: iso(r.createdAt),
});
const rowToCommunity = (r) => ({
  id: r.id,
  name: r.name,
  area: r.area,
  blocks: r.blocks || [],
  deliveryDays: r.deliveryDays || [],
  // Null for a row written before windows became a list; communityWindows() then reads the two
  // cut-off columns below and presents them as the pair they always described.
  windows: Array.isArray(r.windows) && r.windows.length ? r.windows : null,
  morningCutoff: r.morningCutoff || '03:45',
  orderLeadDays: r.orderLeadDays ?? 1,
  eveningCutoff: r.eveningCutoff || '15:00',
  cutoffWarningMinutes: r.cutoffWarningMinutes ?? 15,
  isActive: r.isActive,
});
const rowToCoupon = (r) => ({
  code: r.code,
  label: r.label,
  type: r.type,
  valueBp: r.valueBp,
  valuePaise: r.valuePaise,
  freeProductId: r.freeProductId,
  minOrderPaise: r.minOrderPaise,
  batchId: r.batchId,
  expiresAt: iso(r.expiresAt),
  globalCap: r.globalCap,
  redeemedCount: r.redeemedCount,
  isActive: r.isActive,
});
const rowToStaff = (r) => ({
  id: r.id,
  mobile: r.mobile,
  name: r.name,
  role: r.role,
  aiAccess: r.aiAccess,
  createdAt: iso(r.createdAt),
});

// ── in-memory shape → DB columns ──
const productToRow = (p) => ({
  id: p.id,
  categoryId: p.category,
  name: p.name,
  aliases: p.aliases || [],
  unit: p.unit,
  increment: String(p.increment),
  pricePaise: p.pricePaise,
  costPaise: p.costPaise ?? 0,
  dailyCap: p.dailyCap ?? 100,
  bufferPct: p.bufferPct ?? 10,
  farm: p.farm ?? null,
  image: p.image ?? null,
  blurhash: p.blurhash ?? null,
  variableWeight: !!p.variableWeight,
  diet: p.diet || (p.category === 'cat_meat' ? 'NONVEG' : 'VEG'),
  isSeasonal: !!p.isSeasonal,
  isActive: p.isActive !== false,
  availability: p.availability || 'AVAILABLE',
});
const couponToRow = (c) => ({
  code: String(c.code).toUpperCase(),
  label: c.label ?? null,
  type: c.type,
  valueBp: c.valueBp ?? null,
  valuePaise: c.valuePaise ?? null,
  freeProductId: c.freeProductId ?? null,
  minOrderPaise: c.minOrderPaise ?? 0,
  batchId: c.batchId ?? null,
  expiresAt: new Date(c.expiresAt || '2030-12-31T23:59:59+05:30'),
  globalCap: c.globalCap ?? null,
  redeemedCount: c.redeemedCount ?? 0,
  isActive: c.isActive !== false,
});
const communityToRow = (c) => ({
  id: c.id,
  name: c.name,
  area: c.area ?? null,
  blocks: c.blocks || [],
  deliveryDays: c.deliveryDays || [],
  windows: Array.isArray(c.windows) ? c.windows : [],
  morningCutoff: c.morningCutoff ?? '03:45',
  orderLeadDays: c.orderLeadDays ?? 1,
  eveningCutoff: c.eveningCutoff ?? '15:00',
  cutoffWarningMinutes: c.cutoffWarningMinutes ?? 15,
  isActive: c.isActive !== false,
});
const staffToRow = (s) => ({
  id: s.id,
  mobile: String(s.mobile),
  name: s.name ?? null,
  role: s.role,
  aiAccess: !!s.aiAccess,
});

/**
 * Whether the `Community.windows` column exists in the database yet.
 *
 * This deploys ahead of its schema. Render's build runs `prisma generate` but NOT a migration —
 * this project applies schema changes with `prisma db push`, by hand — so between a deploy and that
 * push the generated client knows a column Postgres does not have. Prisma selects every scalar
 * field by default, so `community.findMany()` throws, and because that call sits inside `loadAll()`
 * the throw took down boot hydration entirely: the API fell back to the in-memory DEMO SEED and
 * disabled persistence, serving three seeded communities in place of the real ones.
 *
 * So: try the full read, and on a missing-column error fall back to selecting only the columns that
 * predate this feature. Communities then come back with no `windows`, which `communityWindows()`
 * already reads as the MORNING/EVENING pair described by the two cut-off columns — the same
 * fallback a pre-windows row gets. The API serves real data throughout; the only thing that waits
 * for `db push` is the ability to EDIT the windows.
 */
let hasWindowsColumn = true;

/**
 * When the column was last found missing. The flag used to be a ONE-WAY LATCH: once a read failed,
 * the process served legacy columns and refused window edits until someone redeployed — so adding
 * the column to the database fixed nothing until the API happened to restart, and the operator was
 * still told to run `db push`. Re-probe instead: after this long, the next read tries the full
 * select again and recovers on its own.
 */
let missingSince = 0;
const REPROBE_MS = 60 * 1000;

/** Every Community column that existed before `windows`. Explicit, so Prisma cannot select it. */
const LEGACY_COMMUNITY_SELECT = {
  id: true,
  name: true,
  area: true,
  blocks: true,
  deliveryDays: true,
  morningCutoff: true,
  eveningCutoff: true,
  cutoffWarningMinutes: true,
  orderLeadDays: true,
  isActive: true,
};

/** Postgres 42703 / Prisma P2022 — "column does not exist". */
const isMissingColumn = (e) =>
  e?.code === 'P2022' || /column .* does not exist/i.test(e?.message || '');

async function findCommunities() {
  if (hasWindowsColumn || Date.now() - missingSince >= REPROBE_MS) {
    try {
      const rows = await prisma.community.findMany();
      if (!hasWindowsColumn) {
        hasWindowsColumn = true;
        // eslint-disable-next-line no-console
        console.error('[persist] Community.windows is present again — window edits will persist.');
      }
      return rows;
    } catch (e) {
      if (!isMissingColumn(e)) throw e;
      const first = hasWindowsColumn;
      hasWindowsColumn = false;
      missingSince = Date.now();
      // eslint-disable-next-line no-console
      if (first)
        console.error(
          '[persist] Community.windows is missing — reading without it, and window edits will not ' +
            'persist. Add it with: ALTER TABLE "Community" ADD COLUMN IF NOT EXISTS "windows" ' +
            "JSONB NOT NULL DEFAULT '[]'::jsonb;  (not `db push`, which drops columns the schema " +
            'does not carry).',
        );
    }
  }
  return prisma.community.findMany({ select: LEGACY_COMMUNITY_SELECT });
}

/** Read every master-data table and return in-memory-shaped collections + the settings row. */
export async function loadAll() {
  const [categories, products, communities, coupons, staff, config, productKnowledge] =
    await Promise.all([
      prisma.category.findMany(),
      prisma.product.findMany(),
      findCommunities(),
      prisma.coupon.findMany(),
      prisma.staff.findMany(),
      prisma.appConfig.findUnique({ where: { id: 1 } }),
      // The operator's product-page text. Optional by design: if the table has not been created
      // yet the shop must still open, on the built-in text. `null` (not []) says "no table", which
      // the admin console reports instead of pretending a save will stick.
      // Inside an async function, so that EVERYTHING that can go wrong is caught — including a
      // generated database client that predates this model, where `prisma.productKnowledge` is
      // simply undefined and `.findMany()` would throw before any `.catch()` existed to catch it.
      // That throw would take the whole catalogue load down with it.
      (async () => {
        try {
          return await prisma.productKnowledge.findMany();
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(
            '[persist] ProductKnowledge table unavailable — product pages use the built-in text and ' +
              'edits cannot be saved. Create it with the SQL in prisma/schema.prisma.',
            e?.message,
          );
          return null;
        }
      })(),
    ]);
  return {
    categories: categories.map(rowToCategory).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
    products: products.map(rowToProduct),
    communities: communities.map(rowToCommunity),
    coupons: coupons.map(rowToCoupon),
    staff: staff.map(rowToStaff),
    config,
    productKnowledge,
  };
}

// ── transactional shapes (stage 2): customers, addresses, orders, payments ──
const customerCreate = (c, w) => ({
  id: c.id,
  mobile: c.mobile,
  name: c.name ?? null,
  email: c.email ?? null,
  walletBalancePaise: w?.balancePaise ?? 0,
  walletLedger: w?.ledger ?? [],
  createdAt: c.createdAt ? new Date(c.createdAt) : undefined,
});
const customerUpdate = (c, w) => ({
  mobile: c.mobile,
  name: c.name ?? null,
  email: c.email ?? null,
  ...(w ? { walletBalancePaise: w.balancePaise ?? 0, walletLedger: w.ledger ?? [] } : {}),
});
const addressToRow = (a, customerId) => ({
  id: a.id,
  customerId,
  communityId: a.communityId,
  block: a.block,
  flat: a.flat,
  floor: a.floor ?? null,
  landmark: a.landmark ?? null,
  recipientName: a.recipientName ?? null,
  contactNumber: a.contactNumber ?? null,
  isDefault: !!a.isDefault,
});
export const orderToRow = (o) => ({
  id: o.id,
  orderNumber: o.orderNumber,
  status: o.status,
  customerId: o.customerId ?? null,
  customerName: o.customerName ?? null,
  mobile: o.mobile ?? null,
  items: o.items ?? [],
  address: o.address ?? null,
  timeline: o.timeline ?? [],
  subtotalPaise: o.subtotalPaise,
  costPaise: o.costPaise ?? 0,
  couponCode: o.couponCode ?? null,
  couponDiscountPaise: o.couponDiscountPaise ?? 0,
  deliveryChargePaise: o.deliveryChargePaise ?? 0,
  // The fee lines and tax this order was placed with. These were computed on every order and never
  // written here, so they lived until the next restart and then the bill was a subtotal and a
  // larger total with nothing in between. Left out when absent (an order from before fees) rather
  // than sent as null: Prisma refuses a bare null on a JSON column, and a snapshot is never unset.
  ...(o.chargeBreakdown ? { chargeBreakdown: o.chargeBreakdown } : {}),
  taxPaise: Math.max(0, Math.round(Number(o.taxPaise) || 0)),
  totalPaise: o.totalPaise,
  walletAppliedPaise: o.walletAppliedPaise ?? 0,
  gatewayAmountPaise: o.gatewayAmountPaise ?? 0,
  deliveryDate: o.deliveryDate ?? null,
  window: o.window ?? null,
  deliveryNote: o.deliveryNote ?? null,
  paymentMethod: o.paymentMethod ?? 'PREPAID',
  codCollectedPaise: o.codCollectedPaise ?? 0,
  codCollectedAt: o.codCollectedAt ?? null,
  deliveryOtp: o.deliveryOtp ?? null,
  deliveryOtpIssuedAt: o.deliveryOtpIssuedAt ?? null,
  deliveredAt: o.deliveredAt ?? null,
  issues: o.issues ?? [],
  cancelRequested: !!o.cancelRequested,
  cancelReason: o.cancelReason ?? null,
  cancelRequestedAt: o.cancelRequestedAt ?? null,
  createdAt: o.createdAt,
});
const paymentToRow = (p) => ({
  id: p.id,
  customerId: p.customerId,
  orderId: p.orderId ?? null,
  purpose: p.purpose,
  amountPaise: p.amountPaise,
  status: p.status,
  razorpayOrderId: p.razorpayOrderId ?? null,
  razorpayPaymentId: p.razorpayPaymentId ?? null,
  // These used to live only in memory. Every refund guard reads refundedPaise, so a restart reset
  // it to zero and the next cancel refunded the whole amount again.
  refundedPaise: Number(p.refundedPaise || 0),
  refundId: p.refundId ?? null,
  refundFailed: !!p.refundFailed,
  refundFailedAt: p.refundFailedAt ? new Date(p.refundFailedAt) : null,
  orphan: !!p.orphan,
  capturedVia: p.capturedVia ?? null,
});

/** Read all transactional tables. Enrichment (address community names) happens in the store. */
export async function loadTransactional() {
  const [
    customers,
    addresses,
    sessions,
    devices,
    redemptions,
    orders,
    payments,
    carts,
    notifications,
    mealLogs,
    ledgerEntries,
  ] = await Promise.all([
    prisma.customer.findMany(),
    prisma.address.findMany(),
    prisma.session.findMany(),
    prisma.device.findMany(),
    prisma.couponRedemption.findMany(),
    prisma.order.findMany(),
    prisma.payment.findMany(),
    // The basket table was added after the others. If it is not in the database yet, boot with
    // empty baskets rather than failing hydration — a throw here would disable persistence for
    // the whole process and drop the API back to seed data.
    prisma.cart.findMany().catch((e) => {
      // eslint-disable-next-line no-console
      console.error('[persist] cart table unavailable, starting with empty baskets:', e?.message);
      return [];
    }),
    // Added after the others — boot with an empty feed rather than failing hydration if the
    // Notification table has not been created on this database yet.
    prisma.notification.findMany().catch((e) => {
      // eslint-disable-next-line no-console
      console.error('[persist] notification table unavailable:', e?.message);
      return [];
    }),
    // Added after the others — boot empty if the MealLog table is not on this database yet.
    prisma.mealLog.findMany().catch((e) => {
      // eslint-disable-next-line no-console
      console.error('[persist] mealLog table unavailable:', e?.message);
      return [];
    }),
    // The wallet ledger TABLE is the record of every movement. Balances and the history shown to a
    // customer used to be rebuilt from a JSON copy on the customer row, which is only refreshed at
    // sign-in — so after a restart a recent refund could be missing from memory, and the guard that
    // stops an order being refunded twice could not see it.
    prisma.walletLedger.findMany({ orderBy: { createdAt: 'desc' } }).catch((e) => {
      // eslint-disable-next-line no-console
      console.error('[persist] walletLedger table unavailable:', e?.message);
      return [];
    }),
  ]);
  return {
    customers,
    addresses,
    sessions,
    devices,
    redemptions,
    orders,
    payments,
    carts,
    notifications,
    mealLogs,
    ledgerEntries,
  };
}

const logErr = (op) => (e) =>
  // eslint-disable-next-line no-console
  console.error(`[persist] ${op} failed:`, e?.message || e);

// ── failed writes are retried, not dropped ──────────────────────────────────
// Review #12 (21 Nov 2026). A write that failed used to be logged and forgotten: the in-memory copy
// kept showing the change, so nobody noticed, and the next restart quietly took it away — an order,
// a payment status, a wallet change. Now:
//   1. a failing write is retried a few times straight away (a blip — a dropped pooled connection —
//      is the common case);
//   2. if it still fails it is PARKED, together with every later write for the same record, so the
//      record's writes still land in the order they were made (a newer row is never overwritten by
//      an older one arriving late);
//   3. a background sweep keeps retrying parked writes, every failure is counted and sent to
//      Sentry, and the backlog size is on /health, so a stuck queue is visible from outside.
// Errors that retrying cannot fix (a unique-constraint clash, a missing parent row) are reported and
// dropped as before — replaying them forever would only block the record's later writes.
const PERMANENT = new Set(['P2002', 'P2003', 'P2025', 'P2000', 'P2006', 'P2007', 'P2011', 'P2012']);
export const isPermanentWriteError = (e) =>
  PERMANENT.has(e?.code) || e?.name === 'PrismaClientValidationError';
const RETRY_DELAYS_MS = process.env.NODE_ENV === 'test' ? [0, 0] : [300, 1500, 4000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** key -> [{ op, fn, args, firstFailedAt, tries }] — parked writes, oldest first, per record */
const parked = new Map();
let unkeyedSeq = 0;
const stats = { failed: 0, recovered: 0, dropped: 0 };

/** For /health and alerts: how many writes are waiting for the database. */
export function writeBacklog() {
  let pending = 0;
  for (const q of parked.values()) pending += q.length;
  return { pending, records: parked.size, ...stats };
}

async function attempt(op, fn, args) {
  let last;
  for (let i = 0; i <= RETRY_DELAYS_MS.length; i += 1) {
    try {
      await fn(...args);
      return { ok: true };
    } catch (e) {
      last = e;
      if (isPermanentWriteError(e)) return { ok: false, permanent: true, error: e };
      if (i < RETRY_DELAYS_MS.length) await sleep(RETRY_DELAYS_MS[i]);
    }
  }
  return { ok: false, permanent: false, error: last };
}

function park(key, item) {
  const q = parked.get(key) || parked.set(key, []).get(key);
  q.push(item);
}

/**
 * Retry every parked record's writes, oldest first. A record stops at its first write that still
 * fails (so its order is kept); other records carry on. Exported for the shutdown drain and tests.
 */
export async function retryParkedWrites() {
  for (const [key, q] of [...parked]) {
    while (q.length) {
      const item = q[0];
      item.tries += 1;
      const r = await attempt(item.op, item.fn, item.args);
      if (r.ok) {
        q.shift();
        stats.recovered += 1;
        continue;
      }
      if (r.permanent) {
        q.shift();
        stats.dropped += 1;
        logErr(item.op)(r.error);
        reportError(r.error, { scope: 'persistence', op: item.op, parked: true });
        continue;
      }
      break; // still unreachable: try this record again on the next sweep
    }
    if (!q.length) parked.delete(key);
  }
  return writeBacklog();
}
if (process.env.NODE_ENV !== 'test')
  setInterval(() => {
    if (parked.size && enabled) retryParkedWrites().catch(() => {});
  }, 15_000).unref();

// Persistence can be switched off at runtime: if boot-time hydration fails, the process is serving
// the in-memory SEED, and letting it write through would overwrite live rows with demo data.
let enabled = persistEnabled;
export function disablePersistence(reason) {
  if (!enabled) return;
  enabled = false;
  // eslint-disable-next-line no-console
  console.error(`[persist] DISABLED for this process — ${reason}`);
  // Loudly, to Sentry. This used to be one console.error on an ephemeral host, which meant the
  // service could spend an hour serving the seed catalogue to real customers and the only trace
  // was a log line nobody was watching. It is an incident, not a log line.
  reportError(new Error(`persistence disabled: ${reason}`), { scope: 'persistence' });
}
/**
 * Turn persistence back on after a hydration retry succeeds.
 *
 * Without this, one failed boot poisoned the process for its entire life: the API served the seed
 * catalogue until somebody noticed and redeployed. On a plan where the instance sleeps and wakes by
 * itself, that is not a rare event — every wake is a fresh boot and a fresh chance for a cold
 * database to refuse the first connection.
 */
export function enablePersistence(reason) {
  if (enabled) return;
  enabled = true;
  // eslint-disable-next-line no-console
  console.error(`[persist] RE-ENABLED — ${reason}`);
}

export const isPersistenceEnabled = () => enabled;

/**
 * Whether a window edit will actually reach the database.
 *
 * False means `communityUpsert` is stripping `windows` before the write, so a deleted slot comes
 * straight back on the next boot and the operator is never told. The route refuses the edit rather
 * than answering 200 and losing it.
 */
export const canPersistWindows = () => !enabled || hasWindowsColumn;

/**
 * Re-check the column before refusing a window edit.
 *
 * Master data is read once, at boot, so a latch set during that read would otherwise stand for the
 * life of the process: the column could be added to the database and every save would still be
 * refused until someone redeployed. This probes directly — one row, one column — and is only
 * reached when the latch is already set, so the happy path costs nothing.
 *
 * @returns {Promise<boolean>} whether a window edit will reach the database.
 */
export async function recheckWindowsColumn() {
  if (canPersistWindows()) return true;
  if (Date.now() - missingSince < REPROBE_MS) return false;
  try {
    await prisma.$queryRaw`select "windows" from "Community" limit 1`;
    hasWindowsColumn = true;
    // eslint-disable-next-line no-console
    console.error('[persist] Community.windows is present now — window edits will persist.');
    return true;
  } catch (e) {
    if (!isMissingColumn(e)) throw e;
    missingSince = Date.now();
    return false;
  }
}

/**
 * Serialise async work per key: the next write for the same record starts only after the previous
 * one settled. Writes for different keys still run concurrently. Without this, two rapid upserts of
 * the same order (create → cancel within ms) travelled the pool independently and the EARLIER row
 * could land last, leaving the DB with the pre-cancel status.
 */
const chains = new Map();
/**
 * Wait for ONE record's queued writes to land.
 *
 * `serialize` already orders writes per key, so awaiting the current tail of a chain means
 * everything queued for that record before this call has completed. Used on the money paths,
 * where responding "captured" before the row exists is the difference between a wallet credit
 * surviving a restart and vanishing with it.
 */
export async function drainChain(key) {
  const tail = chains.get(key);
  if (!tail) return;
  await tail.catch(() => {}); // the caller cares that it finished, not that it succeeded — wt logs
}

/**
 * Wait for the write-behind queue to empty.
 *
 * Writes are deliberately not awaited by their callers — that is what makes the API fast and what
 * makes a deploy dangerous. At shutdown we have one chance to let them land before the process
 * goes away, so this waits for every in-flight chain, bounded, because Render's grace period is
 * finite and being SIGKILLed mid-write is the exact outcome we are avoiding.
 *
 * @param {number} ms how long to wait at most
 * @returns {Promise<{drained:boolean, pending:number}>}
 */
export async function drainPersistence(ms = 4000) {
  // One last go at writes that are waiting for the database; whatever is still parked after this
  // is lost with the process, so it is reported (loudly) rather than vanishing.
  if (parked.size && enabled)
    await Promise.race([retryParkedWrites().catch(() => {}), sleep(Math.min(ms, 2000))]);
  const backlog = writeBacklog().pending;
  if (backlog)
    reportError(new Error(`shutting down with ${backlog} unsaved write(s)`), {
      scope: 'persistence',
    });
  const pendingAtStart = chains.size + loose.size;
  if (!pendingAtStart) return { drained: backlog === 0, pending: backlog };
  const all = Promise.allSettled([...chains.values(), ...loose]);
  const timeout = new Promise((r) => setTimeout(() => r('timeout'), ms));
  const outcome = await Promise.race([all.then(() => 'drained'), timeout]);
  return { drained: outcome === 'drained', pending: chains.size + loose.size };
}

/**
 * Writes that have no record key — deletes by id, staff/community upserts, the ops store's soft
 * writes — never entered `chains`, so the shutdown drain did not wait for them and a deploy could
 * cut them off mid-flight (review #15, 21 Nov 2026). They are held here until they settle.
 */
const loose = new Set();
/**
 * Count an un-awaited write as pending until it settles, so `drainPersistence` waits for it.
 * Returns the same promise. Never adds a rejection of its own: the caller still handles failures.
 * @template T
 * @param {Promise<T>} p
 * @returns {Promise<T>}
 */
export function trackWrite(p) {
  loose.add(p);
  p.finally(() => loose.delete(p)).catch(() => {});
  return p;
}

export function serialize(key, run) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.then(run, run);
  chains.set(key, next);
  // The cleanup chain must never be the thing that reports a failure: `next` belongs to the caller
  // (and every caller via `wt` already catches), but the promise `.finally()` derives from it is
  // ours and nobody awaits it — left bare, a rejected write surfaces as an unhandled rejection.
  next
    .finally(() => {
      if (chains.get(key) === next) chains.delete(key);
    })
    .catch(() => {});
  return next;
}

// Wrap each write so it is a no-op when persistence is off (test / no DATABASE_URL); callers never
// branch. Writes are fire-and-forget (the cache already reflects the change); failures are logged.
// `keyOf(...args)` (optional) names the record so writes to it are applied in call order.
const wt =
  (op, fn, keyOf) =>
  (...args) => {
    if (!enabled) return undefined;
    const key = keyOf ? `${op.split('.')[0]}:${keyOf(...args)}` : null;
    const run = async () => {
      // This record already has writes waiting for the database: queue behind them, never jump
      // ahead (an older parked row would otherwise land after this newer one).
      if (key && parked.get(key)?.length) {
        park(key, { op, fn, args, firstFailedAt: Date.now(), tries: 0 });
        return;
      }
      const r = await attempt(op, fn, args);
      if (r.ok) return;
      stats.failed += 1;
      logErr(op)(r.error);
      if (r.permanent) {
        stats.dropped += 1;
        reportError(r.error, { scope: 'persistence', op });
        return;
      }
      park(key || `unkeyed:${(unkeyedSeq += 1)}`, {
        op,
        fn,
        args,
        firstFailedAt: Date.now(),
        tries: 0,
      });
      reportError(r.error, { scope: 'persistence', op, parked: true });
    };
    return key ? serialize(key, run) : trackWrite(run());
  };

// ── the operator's product-page text ────────────────────────────────────────
// NOT write-behind, unlike `persist` below. An operator presses Save, sees "Saved", and expects the
// app to show it tomorrow. A queued write that is lost when the instance restarts would make that
// a lie with no error anywhere — so these resolve only once the row is in the database, and they
// THROW when it cannot be written, which the route turns into a message the operator can read.

/** True when writes reach a database; false in a memory-only process (tests, local dev). */
export const persistenceOn = () => enabled;

/**
 * Is the table there now? Asked when the console opens an editor after boot found it missing, so
 * that creating the table takes effect without a restart.
 * @returns {Promise<boolean>}
 */
export async function productKnowledgeTableExists() {
  if (!enabled) return true; // memory-only: edits are kept in memory, which is all there is
  try {
    await prisma.productKnowledge.count();
    return true;
  } catch {
    return false;
  }
}

/** @returns {Promise<boolean>} true once stored; false when there is no database to store it in */
export async function saveProductKnowledge(productId, data, updatedBy) {
  // A database is configured but this process has lost it (boot-time hydration failed and has not
  // recovered). Refuse: accepting the edit into memory would show it in the app until the next
  // restart and then silently take it away.
  if (!enabled && persistEnabled)
    throw Object.assign(new Error('The database is unreachable.'), { code: 'DB_UNAVAILABLE' });
  if (!enabled) return false;
  const row = { data, updatedBy: updatedBy || null };
  await prisma.productKnowledge.upsert({
    where: { productId },
    create: { productId, ...row },
    update: row,
  });
  return true;
}

/** @returns {Promise<boolean>} */
export async function deleteProductKnowledge(productId) {
  if (!enabled && persistEnabled)
    throw Object.assign(new Error('The database is unreachable.'), { code: 'DB_UNAVAILABLE' });
  if (!enabled) return false;
  await prisma.productKnowledge.deleteMany({ where: { productId } });
  return true;
}

// The window a completed idempotent response is replayed for, and how long an in-flight reservation
// is honoured before a crashed handler's key may be taken over. Kept in step with lib/idempotency.js.
const IDEMPOTENCY_DONE_TTL_MS = 24 * 60 * 60 * 1000;
const IDEMPOTENCY_INFLIGHT_MS = 2 * 60 * 1000;

/**
 * Read-through for a COMPLETED idempotent response (slice 4): returns the remembered {status, body}
 * when a money-POST with this (customer, key) already finished on any instance within the 24h replay
 * window, else null. An in-flight reservation (completedAt null) is not a completed response.
 * @returns {Promise<{ status: number, body: any } | null>}
 */
export async function getIdempotency(customerId, key) {
  if (!enabled) return null;
  try {
    const row = await prisma.idempotencyRecord.findUnique({
      where: { customerId_key: { customerId, key } },
    });
    if (!row || row.completedAt == null || row.status == null) return null;
    if (Date.now() - new Date(row.completedAt).getTime() > IDEMPOTENCY_DONE_TTL_MS) return null;
    return { status: row.status, body: row.body };
  } catch {
    return null;
  }
}

/**
 * Atomically reserve (customer, key) for a money-POST across instances (slice 4). The composite
 * primary key is the guard: of two concurrent requests, exactly one inserts the row. Returns:
 *   'reserved'  — this request holds the key; proceed.
 *   'in_flight' — another request is handling it right now; refuse (409).
 *   'done'      — a completed response already exists; the caller replays it via getIdempotency.
 *   'no_db'     — no database; the caller uses its in-memory reservation (single server, correct).
 *   'error'     — the store could not be reached; the caller falls back to in-memory.
 * @returns {Promise<'reserved'|'in_flight'|'done'|'no_db'|'error'>}
 */
export async function reserveIdempotency(customerId, key) {
  if (!enabled) return 'no_db';
  const now = Date.now();
  try {
    await prisma.idempotencyRecord.create({ data: { customerId, key } });
    return 'reserved';
  } catch (e) {
    if (e?.code !== 'P2002') return 'error';
    const row = await prisma.idempotencyRecord
      .findUnique({ where: { customerId_key: { customerId, key } } })
      .catch(() => null);
    if (!row) return 'error';
    if (row.completedAt != null) return 'done';
    if (now - new Date(row.createdAt).getTime() < IDEMPOTENCY_INFLIGHT_MS) return 'in_flight';
    // The previous holder never finished (a crashed handler): take the stale reservation over.
    try {
      await prisma.idempotencyRecord.update({
        where: { customerId_key: { customerId, key } },
        data: { createdAt: new Date(now), status: null, body: null },
      });
      return 'reserved';
    } catch {
      return 'in_flight';
    }
  }
}

/**
 * Read-through lookup of a login OTP challenge by mobile — so a code requested on one instance can be
 * verified on another (the request and verify calls can land on different servers behind a load
 * balancer). Only the code hash and expiry are stored, never the raw code. Returns null when there is
 * no database, the row is gone, or the read fails — the in-memory map (correct on a single server) is
 * then the fallback.
 * @returns {Promise<{ codeHash: string, expiresAt: number, attempts: number } | null>}
 */
export async function getOtpChallenge(mobile) {
  if (!enabled) return null; // memory-only (tests, local dev): the in-memory map is the whole truth
  try {
    const row = await prisma.otpChallenge.findUnique({ where: { mobile } });
    if (!row) return null;
    return {
      codeHash: row.codeHash,
      expiresAt: new Date(row.expiresAt).getTime(),
      attempts: row.attempts || 0,
    };
  } catch {
    return null;
  }
}

/**
 * Take one hit of a shared fixed-window rate-limit bucket (slice 7), atomically across instances.
 * Inserts the key's row for a fresh window, or increments it; when the stored window has already
 * expired it resets to this call's window. Returns the post-increment count and the window end.
 * @param {string} key
 * @param {number} windowMs
 * @returns {Promise<{ count: number, resetAt: number } | null>} null when there is no database or
 *   the write fails — the caller then uses its in-memory limiter.
 */
export async function takeRateBucket(key, windowMs) {
  if (!enabled) return null; // memory-only (tests, local dev): the in-process limiter is the truth
  try {
    const reset = new Date(Date.now() + windowMs);
    const rows = await prisma.$queryRaw`
      INSERT INTO "RateBucket" ("key", "count", "resetAt") VALUES (${key}, 1, ${reset})
      ON CONFLICT ("key") DO UPDATE SET
        "count"   = CASE WHEN "RateBucket"."resetAt" <= now() THEN 1 ELSE "RateBucket"."count" + 1 END,
        "resetAt" = CASE WHEN "RateBucket"."resetAt" <= now() THEN ${reset} ELSE "RateBucket"."resetAt" END
      RETURNING "count", "resetAt"`;
    if (Array.isArray(rows) && rows.length)
      return { count: Number(rows[0].count), resetAt: new Date(rows[0].resetAt).getTime() };
    return null;
  } catch {
    return null;
  }
}

/**
 * Read a shared rate-limit bucket's current count WITHOUT taking a hit, used to seed an instance's
 * in-memory lockout state on a cross-instance verify (slice 7). An expired window reads as 0.
 * @param {string} key
 * @returns {Promise<number | null>} the live count, or null when there is no database / on error.
 */
export async function peekRateBucket(key) {
  if (!enabled) return null;
  try {
    const row = await prisma.rateBucket.findUnique({ where: { key } });
    if (!row) return 0;
    return new Date(row.resetAt).getTime() <= Date.now() ? 0 : row.count;
  } catch {
    return null;
  }
}

/**
 * Read-through lookup of a refresh token by its hash. A refresh request can land on an instance that
 * did not mint the token (or that booted before it existed), where the in-memory map misses; without
 * this the customer is wrongly signed out even though the token is live in the shared Session table.
 * Returns the stored customer id + expiry (ms), or null when there is no database, the row is gone,
 * or the read fails — fail-closed, so an uncertain state refuses the rotate rather than minting from
 * it (the request 401s and the app's normal retry asks again).
 * @returns {Promise<{ customerId: string, expiresAt: number } | null>}
 */
export async function getSession(refreshToken) {
  if (!enabled) return null; // memory-only (tests, local dev): the in-memory map is the whole truth
  try {
    const row = await prisma.session.findUnique({ where: { refreshToken } });
    if (!row) return null;
    return { customerId: row.customerId, expiresAt: new Date(row.expiresAt).getTime() };
  } catch {
    return null;
  }
}

/**
 * Take one unit of a daily spend ceiling in the SHARED store (slice 6), atomically, across all
 * instances. Inserts the day's (day, kind) row at 1, or increments it — but only while it is under
 * the cap, so the INSERT…ON CONFLICT…WHERE returns a row only when a unit was actually granted.
 * @returns {Promise<number | 'denied' | null>} the new count when granted, 'denied' at the ceiling,
 *   or null when there is no database or the write fails — the caller then uses its in-memory counter.
 */
export async function takeDailyShared(kind, day, cap) {
  if (!enabled) return null; // memory-only (tests, local dev): the per-process counter is the truth
  try {
    const rows = await prisma.$queryRaw`
      INSERT INTO "DailySpend" ("day", "kind", "count", "updatedAt")
      VALUES (${day}, ${kind}, 1, now())
      ON CONFLICT ("day", "kind")
        DO UPDATE SET "count" = "DailySpend"."count" + 1, "updatedAt" = now()
        WHERE "DailySpend"."count" < ${cap}
      RETURNING "count"`;
    if (Array.isArray(rows) && rows.length) return Number(rows[0].count);
    return 'denied'; // row exists and is already at the ceiling → the WHERE skipped the update
  } catch {
    return null;
  }
}

/**
 * Read-through lookup of a customer's saved basket (slice 5). Baskets already persist (cartSave) and
 * hydrate at boot, but an instance that booted before this customer last changed their cart misses it
 * in memory and shows an empty basket. This fetches the stored basket so another instance can adopt
 * it. Returns { items, couponCode } or null when there is no database, no saved basket, or the read
 * fails — the in-memory map (correct on a single server) is then the fallback.
 * @returns {Promise<{ items: any[], couponCode: string | null } | null>}
 */
export async function getCart(customerId) {
  if (!enabled) return null; // memory-only (tests, local dev): the in-memory map is the whole truth
  try {
    const row = await prisma.cart.findUnique({ where: { customerId } });
    if (!row) return null;
    return { items: Array.isArray(row.items) ? row.items : [], couponCode: row.couponCode || null };
  } catch {
    return null;
  }
}

export const persist = {
  // ── master data (stage 1) ──
  productUpsert: wt(
    'product.upsert',
    (p) => {
      const row = productToRow(p);
      return prisma.product.upsert({ where: { id: p.id }, create: row, update: row });
    },
    (p) => p.id,
  ),
  productDelete: wt('product.delete', (pid) => prisma.product.delete({ where: { id: pid } })),
  categoryUpsert: wt(
    'category.upsert',
    (c) => {
      const row = { id: c.id, name: c.name, tint: c.tint || null, order: Number(c.order) || 0 };
      return prisma.category.upsert({ where: { id: c.id }, create: row, update: row });
    },
    (c) => c.id,
  ),
  categoryDelete: wt('category.delete', (id) => prisma.category.delete({ where: { id } })),
  couponUpsert: wt(
    'coupon.upsert',
    (c) => {
      const row = couponToRow(c);
      return prisma.coupon.upsert({ where: { code: row.code }, create: row, update: row });
    },
    (c) => String(c.code).toUpperCase(),
  ),
  couponDelete: wt('coupon.delete', (code) =>
    prisma.coupon.delete({ where: { code: String(code).toUpperCase() } }),
  ),
  communityUpsert: wt('community.upsert', (c) => {
    const row = communityToRow(c);
    // Same reason as findCommunities(): writing a column the database does not have yet fails the
    // whole upsert, which would lose the delivery-day and block edits riding along with it.
    if (!hasWindowsColumn) delete row.windows;
    return prisma.community.upsert({ where: { id: c.id }, create: row, update: row });
  }),
  staffUpsert: wt('staff.upsert', (s) => {
    const row = staffToRow(s);
    return prisma.staff.upsert({ where: { id: s.id }, create: row, update: row });
  }),
  staffDelete: wt('staff.delete', (sid) => prisma.staff.delete({ where: { id: sid } })),
  configUpdate: wt('config.update', (data) =>
    prisma.appConfig.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data }),
  ),
  // The basket. Serialised per customer: add-then-remove within milliseconds must not land in the
  // wrong order and leave the removed line in the database.
  cartSave: wt(
    'cart.save',
    (cid, c) => {
      const row = { items: c?.items || [], couponCode: c?.couponCode || null };
      return prisma.cart.upsert({
        where: { customerId: cid },
        create: { customerId: cid, ...row },
        update: row,
      });
    },
    (cid) => cid,
  ),
  cartDelete: wt(
    'cart.delete',
    (cid) => prisma.cart.delete({ where: { customerId: cid } }).catch(() => undefined),
    (cid) => cid,
  ),
  // Notification feed. Serialised per notification id so a create then a read-receipt land in order.
  notificationUpsert: wt(
    'notification.upsert',
    (n) => {
      const row = {
        id: n.id,
        customerId: n.customerId,
        type: n.type,
        title: n.title,
        body: n.body,
        data: n.data ?? {},
        readAt: n.readAt ? new Date(n.readAt) : null,
        createdAt: n.createdAt ? new Date(n.createdAt) : new Date(),
      };
      return prisma.notification.upsert({ where: { id: n.id }, create: row, update: row });
    },
    (n) => n.id,
  ),
  // Meal-plan adherence check-ins. Serialised per log id so a create then a photo-analysis update
  // land in order.
  mealLogUpsert: wt(
    'mealLog.upsert',
    (m) => {
      const row = {
        id: m.id,
        customerId: m.customerId,
        date: m.date,
        slot: m.slot,
        mealName: m.mealName ?? null,
        status: m.status,
        plannedKcal: m.plannedKcal ?? null,
        actualKcal: m.actualKcal ?? null,
        items: m.items ?? null,
        photoKey: m.photoKey ?? null,
        note: m.note ?? null,
        confidence: m.confidence ?? null,
        audience: m.audience || 'SUPER_ADMIN',
        createdAt: m.createdAt ? new Date(m.createdAt) : new Date(),
      };
      return prisma.mealLog.upsert({ where: { id: m.id }, create: row, update: row });
    },
    (m) => m.id,
  ),

  // Account deletion: the feed is a readable history of what someone ordered and when.
  notificationsDeleteForCustomer: wt('notification.deleteForCustomer', (customerId) =>
    prisma.notification.deleteMany({ where: { customerId } }),
  ),
  mealLogDelete: wt(
    'mealLog.delete',
    (id) => prisma.mealLog.deleteMany({ where: { id } }),
    (id) => id,
  ),

  // ── transactional (stage 2) ──
  customerUpsert: wt(
    'customer.upsert',
    (c, wallet) =>
      prisma.customer.upsert({
        where: { id: c.id },
        create: customerCreate(c, wallet),
        update: customerUpdate(c, wallet),
      }),
    (c) => c.id,
  ),
  // Same key as customerUpsert on purpose: both write the customer row, so they must not race.
  /**
   * Append one immutable ledger row, and refresh the cached balance on the customer.
   *
   * Both in ONE transaction: a balance that disagrees with its entries is the exact corruption
   * this table exists to prevent, and two separate writes can always land one-and-not-the-other.
   *
   * The unique index on idempotencyKey is the concurrency guard. A duplicate is not an error
   * worth surfacing — it means the movement already happened — so P2002 resolves quietly.
   */
  ledgerAppend: wt(
    'customer.ledger',
    async (entry, cid, balancePaise) => {
      try {
        await prisma.$transaction([
          prisma.walletLedger.create({ data: entry }),
          prisma.customer.update({
            where: { id: cid },
            data: { walletBalancePaise: balancePaise },
          }),
        ]);
      } catch (e) {
        if (e?.code === 'P2002') return; // already applied; the index did its job
        throw e;
      }
    },
    (_entry, cid) => cid,
  ),
  walletUpdate: wt(
    'customer.wallet',
    (cid, balancePaise, ledger) =>
      prisma.customer.update({
        where: { id: cid },
        data: { walletBalancePaise: balancePaise, walletLedger: ledger },
      }),
    (cid) => cid,
  ),
  // Both address writes are keyed by the address id, so an edit and a removal of the SAME address
  // reach the database in the order they were made. Unordered, a slow upsert could land after the
  // delete and bring a removed address back on the next restart.
  addressUpsert: wt(
    'address.upsert',
    (a, cid) => {
      const row = addressToRow(a, cid);
      return prisma.address.upsert({ where: { id: a.id }, create: row, update: row });
    },
    (a) => a.id,
  ),
  // deleteMany, not delete: removing a row that is already gone (a retry, or an address that only
  // ever existed in memory) is a no-op rather than a P2025.
  addressDelete: wt(
    'address.delete',
    (id) => prisma.address.deleteMany({ where: { id } }),
    (id) => id,
  ),
  orderUpsert: wt(
    'order.upsert',
    (o) => {
      const row = orderToRow(o);
      return prisma.order.upsert({ where: { id: o.id }, create: row, update: row });
    },
    (o) => o.id,
  ),
  paymentUpsert: wt(
    'payment.upsert',
    (p) => {
      const row = paymentToRow(p);
      return prisma.payment.upsert({ where: { id: p.id }, create: row, update: row });
    },
    (p) => p.id,
  ),
  sessionUpsert: wt('session.upsert', (refreshToken, customerId, expiresAtMs) =>
    prisma.session.upsert({
      where: { refreshToken },
      create: {
        refreshToken,
        customerId,
        expiresAt: new Date(expiresAtMs || Date.now() + 90 * 864e5),
      },
      update: {},
    }),
  ),
  sessionDelete: wt('session.delete', (refreshToken) =>
    prisma.session.deleteMany({ where: { refreshToken } }),
  ),
  // Login OTP challenges (slice 3). Write-behind like the rest: the code is already minted and held
  // in memory, and a lost queued write only means a cross-instance verify falls back to "request a
  // new code" — never a wrong sign-in.
  otpUpsert: wt('otp.upsert', (mobile, codeHash, expiresAtMs) => {
    const expiresAt = new Date(expiresAtMs || Date.now() + 5 * 60 * 1000);
    return prisma.otpChallenge.upsert({
      where: { mobile },
      create: { mobile, codeHash, expiresAt },
      // A new code gets a fresh guess budget, shared across instances (slice 7).
      update: { codeHash, expiresAt, attempts: 0 },
    });
  }),
  // Count this instance's wrong guess into the shared budget (slice 7). Serialized per mobile so
  // increments land in order; fire-and-forget — enforcement reads the count back at verify time.
  otpAttemptInc: wt(
    'otp.attemptInc',
    (mobile) =>
      prisma.otpChallenge.updateMany({ where: { mobile }, data: { attempts: { increment: 1 } } }),
    (mobile) => mobile,
  ),
  // Count this instance's wrong guess into the shared hourly lockout bucket (slice 7).
  otpFailInc: wt(
    'otp.failInc',
    (mobile) => takeRateBucket(`otp:fail:${mobile}`, 60 * 60 * 1000),
    (mobile) => mobile,
  ),
  otpDelete: wt('otp.delete', (mobile) => prisma.otpChallenge.deleteMany({ where: { mobile } })),
  sessionsDeleteForCustomer: wt('session.deleteForCustomer', (customerId) =>
    prisma.session.deleteMany({ where: { customerId } }),
  ),
  // Idempotent-replay records (slice 4). Write-behind: the reservation is made synchronously via
  // reserveIdempotency (atomic, must not be queued); completing or releasing it only updates the
  // remembered response, so a lost queued write just means a cross-instance retry re-runs instead of
  // replaying — never a double-charge (the reservation already blocked that).
  idempotencyComplete: wt('idempotency.complete', (customerId, key, status, body) =>
    prisma.idempotencyRecord.upsert({
      where: { customerId_key: { customerId, key } },
      create: { customerId, key, status, body, completedAt: new Date() },
      update: { status, body, completedAt: new Date() },
    }),
  ),
  idempotencyDelete: wt('idempotency.delete', (customerId, key) =>
    prisma.idempotencyRecord.deleteMany({ where: { customerId, key } }),
  ),
  // Account deletion: remove a customer's PII collections. Orders/payments/wallet ledger are
  // retained (legal/tax retention) linked to the now-anonymised customer; these three hold PII
  // (delivery addresses, device push tokens) and are deleted outright.
  addressesDeleteForCustomer: wt('address.deleteForCustomer', (customerId) =>
    prisma.address.deleteMany({ where: { customerId } }),
  ),
  devicesDeleteForCustomer: wt('device.deleteForCustomer', (customerId) =>
    prisma.device.deleteMany({ where: { customerId } }),
  ),
  deviceDelete: wt('device.delete', (cid, token) =>
    prisma.device.deleteMany({ where: { expoPushToken: token, customerId: cid } }),
  ),
  deviceUpsert: wt('device.upsert', (cid, token) =>
    prisma.device.upsert({
      where: { expoPushToken: token },
      create: { expoPushToken: token, customerId: cid },
      update: { customerId: cid },
    }),
  ),
  redemptionAdd: wt('redemption.add', (cid, code) =>
    prisma.couponRedemption.upsert({
      where: { couponCode_customerId: { couponCode: String(code).toUpperCase(), customerId: cid } },
      create: { couponCode: String(code).toUpperCase(), customerId: cid },
      update: {},
    }),
  ),
  redemptionDelete: wt('redemption.delete', (cid, code) =>
    prisma.couponRedemption.deleteMany({
      where: { couponCode: String(code).toUpperCase(), customerId: cid },
    }),
  ),
};
