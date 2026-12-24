-- Fooducia — verify the Row-Level-Security posture on a LIVE database (READ-ONLY).
--
-- Safe to run against production: this file only SELECTs from the catalog/information_schema. It
-- writes nothing, locks nothing, and touches no customer data.
--
-- HOW TO RUN (fastest): open the Supabase dashboard → SQL Editor → New query → paste this whole file
-- → Run. You want every row to read status = 'PASS'. Any 'FAIL' row names the offending tables.
--
-- What it checks — the same three invariants CI enforces (supabase/tests/database/security.test.sql)
-- and that prisma/sql/rls.sql applies:
--   1. Every table in `public` has Row Level Security ENABLED (default-deny).
--   2. The `anon` role (the public Supabase/PostgREST key) holds NO privilege on any public table.
--   3. The `authenticated` role holds NO privilege on any public table either.
-- Plus one awareness row for sequences (rls.sql revokes those from the public roles too).
--
-- If any row FAILs, apply the posture and re-run this:
--   pnpm --filter api db:rls      (runs prisma/apply-rls.mjs against DIRECT_URL/DATABASE_URL)

with checks as (
  -- 1. RLS enabled on every public table
  select
    1 as n,
    'Every public table has RLS enabled' as invariant,
    (select count(*)::int
       from pg_tables
      where schemaname = 'public' and rowsecurity = false) as offenders,
    (select coalesce(string_agg(tablename, ', ' order by tablename), '—')
       from pg_tables
      where schemaname = 'public' and rowsecurity = false) as offending_objects

  union all
  -- 2. anon holds no table privilege
  select
    2,
    'anon role holds no privilege on any public table',
    (select count(distinct table_name)::int
       from information_schema.role_table_grants
      where grantee = 'anon' and table_schema = 'public'),
    (select coalesce(string_agg(distinct table_name, ', ' order by table_name), '—')
       from information_schema.role_table_grants
      where grantee = 'anon' and table_schema = 'public')

  union all
  -- 3. authenticated holds no table privilege
  select
    3,
    'authenticated role holds no privilege on any public table',
    (select count(distinct table_name)::int
       from information_schema.role_table_grants
      where grantee = 'authenticated' and table_schema = 'public'),
    (select coalesce(string_agg(distinct table_name, ', ' order by table_name), '—')
       from information_schema.role_table_grants
      where grantee = 'authenticated' and table_schema = 'public')

  union all
  -- 4. (awareness) public roles hold no privilege on any sequence
  select
    4,
    'anon/authenticated hold no privilege on any public sequence',
    (select count(distinct object_name)::int
       from information_schema.role_usage_grants
      where grantee in ('anon', 'authenticated')
        and object_schema = 'public' and object_type = 'SEQUENCE'),
    (select coalesce(string_agg(distinct object_name, ', ' order by object_name), '—')
       from information_schema.role_usage_grants
      where grantee in ('anon', 'authenticated')
        and object_schema = 'public' and object_type = 'SEQUENCE')
)
select
  n,
  case when offenders = 0 then 'PASS ✅' else 'FAIL ❌' end as status,
  invariant,
  offenders,
  offending_objects
from checks
order by n;
