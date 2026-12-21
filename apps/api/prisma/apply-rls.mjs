/**
 * Apply the canonical Row-Level-Security posture (prisma/sql/rls.sql) to the database.
 *
 * This is what turns RLS from a step someone pastes into the Supabase dashboard into something that
 * runs automatically: `db:push` and `db:setup` chain `db:rls`, which runs this. It is idempotent, so
 * running it on every schema push is safe and keeps a newly-added table from being left exposed.
 *
 * It connects on DIRECT_URL (port 5432) rather than the pgbouncer pooler, because the file issues DDL
 * (ALTER TABLE / ALTER DEFAULT PRIVILEGES) that a transaction-pooled connection can't run reliably.
 * Statements are split on the `--;;` markers in rls.sql and sent one at a time through the Prisma
 * client, so no extra Postgres driver dependency is needed.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const here = dirname(fileURLToPath(import.meta.url));
const sql = readFileSync(join(here, 'sql', 'rls.sql'), 'utf8');

// `--;;` on its own line separates statements (it is just a comment to psql, which runs the file
// whole). Each chunk is a single statement — including the DO $$ ... $$ blocks, whose inner
// semicolons must NOT be treated as statement boundaries, which is exactly why we split on the marker
// rather than on ';'.
const statements = sql
  .split(/^\s*--;;\s*$/m)
  .map((s) => s.trim())
  .filter((s) => s && !/^(--[^\n]*\n?)*$/.test(s)); // drop empty / comment-only chunks

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('[rls] DIRECT_URL (or DATABASE_URL) is not set — nothing to connect to.');
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url } } });
try {
  for (const statement of statements) {
    await prisma.$executeRawUnsafe(statement);
  }
  console.log(`[rls] applied ${statements.length} statement(s): RLS on + public roles revoked.`);
} catch (err) {
  console.error('[rls] failed:', err?.message || err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
