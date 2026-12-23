-- Microgreens subscriptions (23 Dec 2026): create the one optional table the subscription payment
-- flow persists to. This project creates tables by hand (see CommunityGeo / DemandArea), so this
-- file is the copy an operator runs; it is word-for-word SETUP_SQL in apps/api/src/subscriptions-db.js.
--
-- WHY: enrolment now charges the first month and the subscription is created only when that payment
-- is captured. Without this table the subscription lives in memory and vanishes on the next restart
-- (a customer charged, with nothing to show). The code deploys ahead of the table and reads it
-- defensively: until this runs, the API boots fine but subscriptions are not durable.
--
-- WHAT THIS CHANGES: creates "Subscription" if it is absent, with two indexes, and switches Row
-- Level Security ON with no policy — so only the database owner (the API) can read it, never the
-- public REST endpoint Supabase puts in front of every table. It holds a customerId and paymentId.
-- It adds nothing to, and changes nothing on, any existing table.
--
-- SAFE TO RUN TWICE: every statement is IF NOT EXISTS; ENABLE ROW LEVEL SECURITY is idempotent.
-- RUN IT: Supabase dashboard -> SQL Editor -> paste this whole file -> Run.
--
-- UNDO: DROP TABLE IF EXISTS "public"."Subscription";   -- (removes every stored subscription)

CREATE TABLE IF NOT EXISTS "Subscription" (
  "id"          TEXT PRIMARY KEY,
  "customerId"  TEXT NOT NULL,
  "planId"      TEXT NOT NULL,
  "planName"    TEXT NOT NULL,
  "sizeKey"     TEXT NOT NULL,
  "status"      TEXT NOT NULL DEFAULT 'Active',
  "pricePaise"  INTEGER NOT NULL,
  "taxRatePct"  INTEGER NOT NULL DEFAULT 0,
  "paidPaise"   INTEGER NOT NULL DEFAULT 0,
  "paymentId"   TEXT,
  "communityId" TEXT,
  "boxesTotal"  INTEGER NOT NULL DEFAULT 4,
  "startDate"   TEXT NOT NULL,
  "skipsUsed"   INTEGER NOT NULL DEFAULT 0,
  "pausedAt"    TEXT,
  "boxes"       JSONB NOT NULL DEFAULT '[]'::jsonb,
  "settings"    JSONB NOT NULL DEFAULT '{}'::jsonb,
  "address"     JSONB,
  "feedback"    JSONB,
  "refundPaise" INTEGER,
  "startedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "cancelledAt" TIMESTAMP(3)
);

CREATE INDEX IF NOT EXISTS "Subscription_customerId_idx" ON "Subscription" ("customerId");
CREATE INDEX IF NOT EXISTS "Subscription_status_idx" ON "Subscription" ("status");

ALTER TABLE "Subscription" ENABLE ROW LEVEL SECURITY;
