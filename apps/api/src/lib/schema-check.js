/**
 * Boot-time + on-demand guardrail against a forgotten migration.
 *
 * Tables in this project are applied BY HAND in the Supabase SQL editor, not automatically on deploy
 * (see prisma/sql/*.sql, and the per-feature `CREATE TABLE IF NOT EXISTS` in subscriptions-db.js /
 * ops-store.js / demand-db.js). The app is written to boot and run safely when an optional table is
 * missing — the feature just stays dormant — which is safe but SILENT: a skipped migration can leave
 * a whole feature quietly off with nothing to show for it.
 *
 * This makes that miss LOUD without touching the data: it lists any expected table that is absent, as
 * a one-line warning at boot and a `schema.missingTables` field on /health (behind HEALTH_TOKEN). It
 * only ever READS `information_schema`; it never creates, alters or drops anything, so it changes
 * nothing about the owner-runs-migrations model — it just stops a skipped step from being invisible.
 *
 * EXPECTED_TABLES mirrors the models in prisma/schema.prisma (table name equals model name; the
 * schema sets no explicit table-name mapping).
 * test/schema-check.test.js asserts the two stay in step, so adding a model without listing it here
 * fails CI rather than silently slipping past the guardrail. Keep it in sync with
 * prisma/sql/verify-tables.sql (the read-only full check the owner runs in Supabase).
 */
import { prisma } from '../db.js';
import { persistEnabled } from '../persistence.js';

/** The 25 tables every production database is expected to have. */
export const EXPECTED_TABLES = [
  'Category',
  'Product',
  'ProductKnowledge',
  'CommunityGeo',
  'DemandArea',
  'DemandSubscription',
  'Community',
  'Coupon',
  'CouponRedemption',
  'Customer',
  'OtpChallenge',
  'RateBucket',
  'Session',
  'Device',
  'Notification',
  'MealLog',
  'Address',
  'Order',
  'Payment',
  'Staff',
  'ProcurementRecord',
  'Cart',
  'IdempotencyRecord',
  'AppConfig',
  'DailySpend',
  'AdminAction',
  'WalletLedger',
  'OpsRecord',
  'Subscription',
];

/**
 * Last result, cached so /health answers from memory instead of querying on every probe.
 * @type {{ checked: boolean, missing: string[], at: number|null }}
 */
let last = { checked: false, missing: [], at: null };

/** The cached result of the most recent check (boot, or a `/health?tables=1` request). */
export function lastSchemaCheck() {
  return last;
}

/**
 * Read information_schema and report which expected tables are absent.
 *
 * Never throws: with no database configured (in-memory mode) or on any query error it reports
 * `checked:false`, so a health probe is never turned into an error — "I could not look" is told
 * apart from "nothing is missing".
 *
 * @returns {Promise<{ checked: boolean, missing: string[], at: number }>}
 */
export async function checkMissingTables() {
  if (!persistEnabled) {
    last = { checked: false, missing: [], at: Date.now() };
    return last;
  }
  try {
    const rows = /** @type {Array<{ table_name: string }>} */ (
      await prisma.$queryRaw`
        SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
      `
    );
    const present = new Set(rows.map((r) => r.table_name));
    const missing = EXPECTED_TABLES.filter((t) => !present.has(t));
    last = { checked: true, missing, at: Date.now() };
    return last;
  } catch {
    // Could not read the catalogue (database unreachable, permissions) — say so rather than claim
    // everything is present. The fetch/route layer reports its own failure elsewhere.
    last = { checked: false, missing: [], at: Date.now() };
    return last;
  }
}
