-- pgTAP security invariants for the Fooducia database.
--
-- These assert the properties the live pentest verified by hand, so a future migration can't quietly
-- undo them: every table in the public schema must have Row Level Security ENABLED (the default-deny
-- posture that keeps the anon key from reading another customer's rows), and the anon/authenticated
-- roles must not hold blanket table privileges.
--
-- Run locally against a database that has the schema applied:
--   supabase test db                        # Supabase CLI, picks up supabase/tests/**/*.sql
-- or directly with psql on a DB that has pgTAP installed:
--   psql "$DATABASE_URL" -c 'create extension if not exists pgtap;'
--   psql "$DATABASE_URL" -f supabase/tests/database/security.test.sql

begin;
select plan(3);

-- 1. Every table in public has RLS enabled. is_empty => the "offending tables" query returns nothing.
select is_empty(
  $$ select tablename from pg_tables
       where schemaname = 'public' and rowsecurity = false $$,
  'every public table has row level security enabled'
);

-- 2. The anonymous role holds NO privilege on any public table. (This replaces an earlier assertion
--    that every RLS table carry a policy: that contradicts the deliberate design here, which is
--    default-deny with NO policy — the API connects as the database owner and bypasses RLS, and the
--    public roles are fully revoked, so a table with RLS and no policy is exactly the locked-down
--    state we want. The genuine exposure to guard against is a privilege leaking to a public role.)
select is_empty(
  $$ select table_name from information_schema.role_table_grants
      where grantee = 'anon' and table_schema = 'public' $$,
  'anon role has no privileges on public tables'
);

-- 3. The authenticated role holds NO privilege on any public table either. This app does not use
--    Supabase Auth — logged-in access goes through the API as the owner — so `authenticated` must be
--    just as locked out as `anon` at the public REST endpoint.
select is_empty(
  $$ select table_name from information_schema.role_table_grants
      where grantee = 'authenticated' and table_schema = 'public' $$,
  'authenticated role has no privileges on public tables'
);

select * from finish();
rollback;
