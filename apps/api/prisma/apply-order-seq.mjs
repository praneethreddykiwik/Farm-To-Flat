/**
 * Create the order-number sequence (prisma/sql/order-number-seq.sql) in the database.
 *
 * This is the companion to apply-rls.mjs: `db:push` and `db:setup` chain `db:order-seq`, which runs
 * this, so the sequence that hands out F2F-#### order numbers exists before the app needs it — and
 * before `db:rls` runs, so the public roles get revoked on it along with every other sequence.
 *
 * It connects on DIRECT_URL (port 5432) rather than the pgbouncer pooler, because CREATE SEQUENCE is
 * DDL that a transaction-pooled connection can't run reliably. Statements are split on the `--;;`
 * markers in the SQL file and sent one at a time through the Prisma client — no extra driver needed.
 * It is idempotent (CREATE SEQUENCE IF NOT EXISTS + a GREATEST-guarded setval), so running it on
 * every schema push is safe.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(join(here, 'sql', 'order-number-seq.sql'), 'utf8');

const statements = sql
  .split(/^\s*--;;\s*$/m)
  .map((s) => s.trim())
  .filter((s) => s && !/^(--[^\n]*\n?)*$/.test(s)); // drop empty / comment-only chunks

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('[order-seq] DIRECT_URL (or DATABASE_URL) is not set — nothing to connect to.');
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url } } });
try {
  for (const statement of statements) {
    await prisma.$executeRawUnsafe(statement);
  }
  console.log(`[order-seq] applied ${statements.length} statement(s): order_number_seq ready.`);
} catch (err) {
  console.error('[order-seq] failed:', err?.message || err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
