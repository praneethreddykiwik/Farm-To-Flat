/**
 * The database side of microgreens subscriptions — ONE optional table, mirroring demand-db.js.
 *
 * Optional, because this code deploys ahead of its schema (this project creates tables by hand). A
 * missing table must never stop the shop opening, so the read is caught and reported as `null` —
 * "no table" — which is different from `[]`, "a table with nothing in it".
 *
 * DURABLE, unlike persist.* : the money-critical writes (create-on-payment, cancel-and-refund) are
 * awaited and they throw. A customer who was charged for a month, or refunded for cancelling, has
 * been promised something that must still be true after the next restart; a queued write that is
 * lost would make that a lie with no error anywhere. The low-stakes changes (skip/pause/size) write
 * fire-and-logged — a lost one just reverts that single change on the next restart.
 *
 * Exported as one object so a test can make a single write fail the way a missing table does.
 */
import { prisma } from './db.js';
import { persistEnabled, persistenceOn } from './persistence.js';

/**
 * The statement that creates this table, word for word what an operator is told to run when it is
 * missing. One copy, here, so the error message, the admin console and prisma/schema.prisma cannot
 * drift apart. `IF NOT EXISTS` throughout: safe to run twice.
 *
 * Row-level security is switched ON with no policy, which on Supabase means "nobody but the database
 * owner" — the API connects as the owner and is unaffected, while the public REST endpoint Supabase
 * puts in front of every table can read nothing. The table holds a customer id and payment id, so
 * without that line it would be readable with the public key.
 */
export const SETUP_SQL = {
  subscriptions:
    'CREATE TABLE IF NOT EXISTS "Subscription" ("id" TEXT PRIMARY KEY, ' +
    '"customerId" TEXT NOT NULL, "planId" TEXT NOT NULL, "planName" TEXT NOT NULL, ' +
    '"sizeKey" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT \'Active\', ' +
    '"pricePaise" INTEGER NOT NULL, "taxRatePct" INTEGER NOT NULL DEFAULT 0, ' +
    '"paidPaise" INTEGER NOT NULL DEFAULT 0, "paymentId" TEXT, "communityId" TEXT, ' +
    '"boxesTotal" INTEGER NOT NULL DEFAULT 4, "startDate" TEXT NOT NULL, ' +
    '"skipsUsed" INTEGER NOT NULL DEFAULT 0, "pausedAt" TEXT, ' +
    '"boxes" JSONB NOT NULL DEFAULT \'[]\'::jsonb, ' +
    '"settings" JSONB NOT NULL DEFAULT \'{}\'::jsonb, "address" JSONB, "feedback" JSONB, ' +
    '"refundPaise" INTEGER, ' +
    '"startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    '"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
    '"cancelledAt" TIMESTAMP(3)); ' +
    'CREATE INDEX IF NOT EXISTS "Subscription_customerId_idx" ON "Subscription" ("customerId"); ' +
    'CREATE INDEX IF NOT EXISTS "Subscription_status_idx" ON "Subscription" ("status"); ' +
    'ALTER TABLE "Subscription" ENABLE ROW LEVEL SECURITY;',
};

/** Prisma's "that table does not exist" — and a generated client that predates the model. */
export const isMissingTable = (e) =>
  e?.code === 'P2021' || /table\b.*\bdoes not exist/i.test(String(e?.message || ''));

const unreachable = () =>
  Object.assign(new Error('The database is unreachable.'), { code: 'DB_UNAVAILABLE' });

/**
 * The Prisma delegate for the model — or a missing-table error if the generated client has never
 * heard of it (a deploy whose `prisma generate` ran against an older schema). Without this the
 * failure would be a TypeError on `undefined.findMany`, which nothing downstream recognises.
 * @returns {any}
 */
function model() {
  const m = /** @type {any} */ (prisma).subscription;
  if (!m)
    throw Object.assign(
      new Error('The table Subscription does not exist in the generated client.'),
      {
        code: 'P2021',
      },
    );
  return m;
}

/**
 * Should this write go to a database?
 * @returns {boolean} false in a memory-only process (tests, local dev) — memory is all there is
 * @throws when a database is configured but this process has lost it: refusing is the only honest
 *   answer, since an edit accepted into memory would vanish at the next restart
 */
function writable() {
  if (persistenceOn()) return true;
  if (persistEnabled) throw unreachable();
  return false;
}

const iso = (d) => (d && d.toISOString ? d.toISOString() : d || null);
const date = (s) => (s ? new Date(s) : null);

/** Row → the in-memory subscription shape the store holds. */
const rowToSub = (r) => ({
  id: r.id,
  customerId: r.customerId,
  planId: r.planId,
  planName: r.planName,
  sizeKey: r.sizeKey,
  status: r.status || 'Active',
  pricePaise: r.pricePaise,
  taxRatePct: r.taxRatePct ?? 0,
  paidPaise: r.paidPaise ?? 0,
  paymentId: r.paymentId ?? null,
  communityId: r.communityId ?? null,
  boxesTotal: r.boxesTotal ?? 4,
  startDate: r.startDate,
  skipsUsed: r.skipsUsed ?? 0,
  pausedAt: r.pausedAt ?? null,
  boxes: Array.isArray(r.boxes) ? r.boxes : [],
  settings: r.settings && typeof r.settings === 'object' ? r.settings : {},
  address: r.address ?? null,
  feedback: r.feedback ?? null,
  refundPaise: r.refundPaise ?? null,
  startedAt: iso(r.startedAt),
  createdAt: iso(r.createdAt),
  cancelledAt: iso(r.cancelledAt),
});

/** The in-memory subscription → a row (everything but the id, which keys the upsert). */
const subToRow = (s) => ({
  customerId: s.customerId,
  planId: s.planId,
  planName: s.planName,
  sizeKey: s.sizeKey,
  status: s.status || 'Active',
  pricePaise: s.pricePaise,
  taxRatePct: s.taxRatePct ?? 0,
  paidPaise: s.paidPaise ?? 0,
  paymentId: s.paymentId ?? null,
  communityId: s.communityId ?? null,
  boxesTotal: s.boxesTotal ?? 4,
  startDate: s.startDate,
  skipsUsed: s.skipsUsed ?? 0,
  pausedAt: s.pausedAt ?? null,
  boxes: s.boxes || [],
  settings: s.settings || {},
  address: s.address ?? null,
  feedback: s.feedback ?? null,
  refundPaise: s.refundPaise ?? null,
  startedAt: date(s.startedAt) || new Date(),
  createdAt: date(s.createdAt) || new Date(),
  cancelledAt: date(s.cancelledAt),
});

export const subscriptionsDb = {
  /**
   * Everything, for boot and for "look again". `null` when the table is not there — different from
   * `[]`. Reads unconditionally (boot hydration calls this while persistence is still switched off),
   * so only call it in a process that has a database.
   * @returns {Promise<{ subscriptions: any[]|null }>}
   */
  async loadAll() {
    let subscriptions = null;
    try {
      subscriptions = (await model().findMany()).map(rowToSub);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(
        '[persist] Subscription table unavailable — create it with the SQL in prisma/schema.prisma.',
        e?.message,
      );
      subscriptions = null;
    }
    return { subscriptions };
  },

  /** @returns {Promise<boolean>} true once stored; false when there is no database to store it in */
  async saveSubscription(sub) {
    if (!writable()) return false;
    const row = subToRow(sub);
    await model().upsert({ where: { id: sub.id }, create: { id: sub.id, ...row }, update: row });
    return true;
  },

  /** @returns {Promise<boolean>} */
  async deleteSubscription(id) {
    if (!writable()) return false;
    await model().deleteMany({ where: { id } });
    return true;
  },

  /** Erasure: every subscription one person holds. @returns {Promise<boolean>} */
  async deleteSubscriptionsForCustomer(customerId) {
    if (!writable()) return false;
    await model().deleteMany({ where: { customerId } });
    return true;
  },
};
