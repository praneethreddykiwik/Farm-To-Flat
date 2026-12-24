/**
 * Verify the Row-Level-Security posture on whatever database DIRECT_URL / DATABASE_URL points at.
 *
 * READ-ONLY: this script only runs SELECTs against the catalog and information_schema. It writes
 * nothing and is safe to run against the live production database — unlike apply-rls.mjs, which
 * issues DDL. Use it to answer "is RLS actually on in production?" without opening the dashboard, and
 * to re-confirm after apply-rls.mjs has run.
 *
 *   pnpm --filter api db:rls:verify        # uses apps/api/.env (DIRECT_URL / DATABASE_URL)
 *   DATABASE_URL='postgres://…' node apps/api/prisma/verify-rls.mjs
 *
 * It checks the same three invariants CI enforces (supabase/tests/database/security.test.sql) and
 * that prisma/sql/rls.sql applies, plus an awareness check on sequences. Exit code 0 = all pass,
 * 1 = at least one invariant failed (so it can gate a release or run in CI against a real DB).
 *
 * Connects on DIRECT_URL (direct 5432) when available — same choice apply-rls.mjs makes — falling
 * back to DATABASE_URL. Reads go fine over the pooler too, so either works here.
 */
import { PrismaClient } from '@prisma/client';

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('[rls:verify] DIRECT_URL (or DATABASE_URL) is not set — nothing to connect to.');
  process.exit(1);
}

// Each check returns the objects that VIOLATE the invariant; an empty list is a pass. All SELECT.
const CHECKS = [
  {
    name: 'Every public table has RLS enabled',
    sql: `SELECT tablename AS object
            FROM pg_tables
           WHERE schemaname = 'public' AND rowsecurity = false
           ORDER BY tablename`,
  },
  {
    name: 'anon role holds no privilege on any public table',
    sql: `SELECT DISTINCT table_name AS object
            FROM information_schema.role_table_grants
           WHERE grantee = 'anon' AND table_schema = 'public'
           ORDER BY object`,
  },
  {
    name: 'authenticated role holds no privilege on any public table',
    sql: `SELECT DISTINCT table_name AS object
            FROM information_schema.role_table_grants
           WHERE grantee = 'authenticated' AND table_schema = 'public'
           ORDER BY object`,
  },
  {
    name: 'anon/authenticated hold no privilege on any public sequence',
    sql: `SELECT DISTINCT object_name AS object
            FROM information_schema.role_usage_grants
           WHERE grantee IN ('anon', 'authenticated')
             AND object_schema = 'public' AND object_type = 'SEQUENCE'
           ORDER BY object`,
  },
];

const prisma = new PrismaClient({ datasources: { db: { url } } });
let failed = 0;
try {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return '(unparseable url)';
    }
  })();
  console.log(`[rls:verify] checking ${host}\n`);

  for (const check of CHECKS) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await prisma.$queryRawUnsafe(check.sql);
    const offenders = rows.map((r) => r.object);
    if (offenders.length === 0) {
      console.log(`  PASS  ${check.name}`);
    } else {
      failed += 1;
      console.log(`  FAIL  ${check.name}`);
      console.log(`        offending: ${offenders.join(', ')}`);
    }
  }

  console.log('');
  if (failed === 0) {
    console.log('[rls:verify] ✅ RLS posture OK — every public table is locked down.');
  } else {
    console.log(
      `[rls:verify] ❌ ${failed} invariant(s) failed. Run \`pnpm --filter api db:rls\` to apply the posture, then re-run this.`,
    );
    process.exitCode = 1;
  }
} catch (err) {
  console.error('[rls:verify] failed to run:', err?.message || err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
