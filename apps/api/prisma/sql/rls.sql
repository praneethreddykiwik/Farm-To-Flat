-- Canonical Row-Level-Security posture for the Fooducia `public` schema.
--
-- Converted from the hand-run 2026-11-21 dashboard script into something applied automatically:
-- `pnpm --filter api db:rls` runs it, and `db:push` / `db:setup` now chain it, so RLS is no longer a
-- step anyone has to remember after a schema change. It is fully idempotent — safe to run every push.
--
-- DESIGN: default-deny, no policy. The API connects as the database owner and bypasses RLS, while
-- the public PostgREST roles (anon, authenticated) get RLS-on + every privilege revoked — so the
-- public REST endpoint Supabase exposes in front of each table can read and write nothing. This is
-- the posture supabase/tests/database/security.test.sql asserts and the CI `rls` job verifies on a
-- throwaway database, so a future schema change can't quietly reopen a table.
--
-- Statements are separated by `--;;` lines: a plain comment to psql (which runs the whole file), and
-- the split marker apply-rls.mjs uses to send each statement through the Prisma client one at a time.

-- 1. Enable RLS on every table in `public` that doesn't already have it.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND rowsecurity = false LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', t.tablename);
    RAISE NOTICE 'RLS enabled on public.%', t.tablename;
  END LOOP;
END $$;
--;;
-- 2. Revoke every privilege on every public table from the public roles. The owner (the API) keeps
--    its access. Guarded by role existence so this file also runs on a plain Postgres (e.g. CI, or a
--    self-hosted Postgres) that has no Supabase roles.
DO $$
DECLARE t record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON %I.%I FROM anon', 'public', t.tablename);
    END LOOP;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON %I.%I FROM authenticated', 'public', t.tablename);
    END LOOP;
  END IF;
END $$;
--;;
-- 3. Revoke on sequences too, so nextval()/currval() on a serial column isn't reachable either.
DO $$
DECLARE s record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    FOR s IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON SEQUENCE %I.%I FROM anon', 'public', s.sequencename);
    END LOOP;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    FOR s IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' LOOP
      EXECUTE format('REVOKE ALL ON SEQUENCE %I.%I FROM authenticated', 'public', s.sequencename);
    END LOOP;
  END IF;
END $$;
--;;
-- 4. Best-effort: stop a future table created in `public` from granting itself to the public roles
--    by default. Step 2 (run on every push) is what actually guarantees the posture; this just keeps
--    a freshly-created table from being briefly exposed before the next push. Harmless if redundant.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM authenticated';
  END IF;
END $$;
