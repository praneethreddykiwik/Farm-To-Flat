-- Fooducia — verify every expected table EXISTS on a LIVE database, and that no view bypasses RLS.
-- READ-ONLY. Safe to run against production: only SELECTs from the catalog/information_schema. It
-- writes nothing, locks nothing, touches no customer data. (Companion to verify-rls.sql.)
--
-- HOW TO RUN: Supabase dashboard -> SQL Editor -> New query -> paste this whole file -> Run.
--   Section 1  you want status = 'PASS' and an empty "missing" list (all 25 Prisma models present).
--   Section 2  you want ZERO rows (no RLS-bypassing security_definer view in an exposed schema).
--
-- The expected list is the Prisma schema (apps/api/prisma/schema.prisma) as of 31 Dec 2026: 25
-- models, table name = model name (no @@map), all in schema `public`. If Section 1 lists a missing
-- table, a migration has not been applied yet — run the matching SQL in prisma/sql/ for it
-- (e.g. 2026-12-23-subscriptions.sql for Subscription), then re-run this file.

-- ── Section 1: all expected tables present ───────────────────────────────────
with expected(name) as (
  values
    ('Category'), ('Product'), ('ProductKnowledge'), ('CommunityGeo'), ('DemandArea'),
    ('DemandSubscription'), ('Community'), ('Coupon'), ('CouponRedemption'), ('Customer'),
    ('Session'), ('Device'), ('Notification'), ('MealLog'), ('Address'),
    ('Order'), ('Payment'), ('Staff'), ('ProcurementRecord'), ('Cart'),
    ('AppConfig'), ('AdminAction'), ('WalletLedger'), ('OpsRecord'), ('Subscription')
),
present as (
  select table_name as name
    from information_schema.tables
   where table_schema = 'public' and table_type = 'BASE TABLE'
),
missing as (
  select e.name from expected e left join present p on p.name = e.name where p.name is null
)
select
  case when (select count(*) from missing) = 0 then 'PASS' else 'FAIL' end            as status,
  (select count(*) from expected)                                                     as expected_tables,
  (select count(*) from expected e join present p on p.name = e.name)                 as present_tables,
  coalesce((select string_agg(name, ', ' order by name) from missing), '—')           as missing_tables;

-- ── Section 2: no view bypasses Row-Level Security (attack #12) ───────────────
-- A Postgres view runs with its owner's rights by default (security_definer-style), so a view over
-- an RLS-protected table can leak rows the caller shouldn't see. Postgres 15+ fixes this per-view
-- with security_invoker=on. This lists any view in an exposed schema that is NOT security_invoker.
-- Expected result: ZERO rows (the app ships no such views; RLS lives on the base tables).
select
  table_schema as schema,
  table_name   as view,
  'not security_invoker — set `alter view "'||table_name||'" set (security_invoker = on);` or confirm it is intentional' as action
  from information_schema.views v
 where v.table_schema in ('public', 'api')
   and not exists (
     select 1
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = v.table_schema
        and c.relname = v.table_name
        and c.reloptions @> array['security_invoker=true']
   )
 order by 1, 2;
