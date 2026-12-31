# Fooducia — Disaster Recovery Runbook

_Drafted 31 December 2026. Covers the production API (`f2f-api` on Render) and its single Supabase
Postgres database (Mumbai / `ap-south-1`). Read this once now, run the drill in §6 once, and you will
never have to think through a database loss for the first time while it is happening._

> **Two standing rules this runbook never breaks.** (1) A restore happens inside the Supabase
> console, never by running destructive SQL against a live database. (2) The old Tokyo database is a
> frozen cold copy — never modify, pause, or delete it except as §7 allows, and only the owner does
> that.

---

## 0. The 60-second version

If Mumbai is **gone and not coming back**, recovery is four moves:

1. **Restore** the database (Supabase console → PITR or latest backup → into the same project, or a
   new one if the project/region is lost).
2. **Point** `f2f-api` at the recovered database — change `DATABASE_URL` in the Render dashboard.
3. **Redeploy** `f2f-api` (it also redeploys automatically when an env var changes).
4. **Verify** `curl https://api.fooducia.in/health` → `ok: true`, `data: "database"`,
   `dbRegionName` correct, `unsavedWrites` draining to 0. Then a quick smoke test (login, catalog,
   one test order).

Everything below is the detail behind those four moves, plus how to rehearse them.

---

## 1. Current posture (what we are protecting, and its one weakness)

| | |
| --- | --- |
| **Primary** | Supabase Postgres, **Mumbai (`ap-south-1`)** |
| **How the API finds it** | the `DATABASE_URL` env var on the Render `f2f-api` service (falls back to `SUPABASE_URL`). **Nothing in the codebase hardcodes a database** — the live DB is 100% whatever `DATABASE_URL` points at, which is why `/health` reports the region it actually booted with. |
| **Standby** | **none.** There is no live replica and no automatic failover. |
| **Tokyo (`ap-northeast-1`)** | a **stale cold copy**, frozen at the Tokyo→Mumbai switch. Useful only as an absolute last resort, with data loss back to that date. |

**The gap this runbook addresses:** one database, no live standby, no auto-failover. So DR is a
**manual restore-and-redeploy**. This document's job is to make that fast, correct, and rehearsed —
not to pretend it is automatic.

### Recovery objectives

| | Target | Depends on |
| --- | --- | --- |
| **RPO** (max data loss) | **≈ seconds–minutes** with PITR on; **up to 24 h** on daily backups alone | **PITR must be enabled** (see §2) |
| **RTO** (time to back online) | **≤ 60 min** (restore + redeploy + verify) | measure your real number in the §6 drill |

---

## 2. Before you need it (do these now — mostly one-time)

- [ ] **Enable PITR** (Point-in-Time Recovery) on the Mumbai project — Supabase → Project → Database →
      Backups. This is the single biggest DR win: it takes RPO from "last nightly backup" to seconds.
      _(Owner, in the Supabase console; it is a paid add-on.)_
- [ ] **Confirm daily backups are on** and note the **retention window**.
- [ ] **Stash the current `DATABASE_URL`** (and `DIRECT_URL`/`SUPABASE_URL` if set) somewhere safe —
      your password manager, **not** the repo. You want it on hand when you are stressed.
- [ ] **Confirm access**: you can reach the Supabase org as owner, and the Render `f2f-api` service.
- [ ] **Run the restore drill (§6) once.** An untested backup is not a backup.

---

## 3. Detect & decide — is this actually a DR event?

**First, rule out a transient blip.** The API already self-heals a short database outage: on a failed
connection it **fails closed** (serves nothing, not stale seed data) and **retries forever in the
background**, switching persistence back on the moment the database answers. You do nothing and it
recovers.

**Symptoms of an outage (transient or real):**
- `curl https://api.fooducia.in/health` → HTTP **503**, `ok: false`,
  `data: "in-memory seed (DATABASE UNAVAILABLE)"`.
- Render logs show `[boot] rehydration attempt failed, retrying…`.

**Decide:**

| If… | Then |
| --- | --- |
| Supabase status is green and it recovers within a few minutes | **Not a DR event.** Let the API self-heal. |
| Mumbai project is unreachable for an extended period, but the project still exists | **Restore in place** (§4, source A). |
| The project or region is lost, or data is corrupted/wrongly deleted | **Restore to a point in time / new project** (§4, source A or B). |
| Supabase itself is wholly unavailable and you must be up now | **Last resort: Tokyo cold copy** (§4, source C) — accept data loss. |

---

## 4. Recover — the procedure

### Choose the recovery source

| Source | When | Data loss |
| --- | --- | --- |
| **A. Restore the Mumbai project** (PITR to just before the incident, or latest backup) | project still exists; corruption or accidental delete | ~0 with PITR |
| **B. Fresh project from the latest backup** | the project/region is gone | up to the backup's age (seconds with PITR, else ≤24 h) |
| **C. Tokyo cold copy** | A and B are both impossible and you must be live | **large** — back to the switch date |

### Steps (same shape for A/B; C skips the restore)

1. **Restore** in the Supabase console (PITR → pick the timestamp, or Backups → latest). For source B,
   create the new project **in `ap-south-1` (Mumbai)** to keep customers' queries local.
2. **New project only** — bring it up to contract before pointing traffic at it:
   - apply row-level security: `pnpm --filter api db:rls`
   - confirm the schema: paste `apps/api/prisma/sql/verify-tables.sql` into the SQL editor
     (Section 1 = PASS, Section 2 = zero rows). This is the same read-only checker `/health` uses.
   - row-count parity vs the last known good, if you have it: the region-move kit's
     `apps/api/scripts/region-move/compare-db.sh` (and `verify-clone.sh`).
3. **Grab the pooled connection string** for the recovered database (Supabase → Project → Connect →
   the `...pooler.supabase.com` URI — the pooled one, not the direct 5432).
4. **Point Render at it** — on `f2f-api`, set `DATABASE_URL` (and `DIRECT_URL`/`SUPABASE_URL` if you
   use them) to the recovered string. Do the same on `f2f-api-staging` only if staging shared the DB.
5. **Redeploy** `f2f-api` (changing an env var triggers a deploy; otherwise Manual Deploy → "Deploy
   latest commit").
6. **Verify** — the deploy is not done until all of these are true:
   ```bash
   curl -s https://api.fooducia.in/health | python3 -m json.tool
   ```
   - `ok: true`, `data: "database"` (not `in-memory seed`)
   - `dbRegionName` = the region you restored into (e.g. `"Mumbai"`)
   - `unsavedWrites` present and **draining to 0** (the write-behind queue flushing)
   - then a human smoke test: **log in, open the catalog, place a ₹ test order, check a wallet
     balance**. If any fails, stop and investigate before announcing recovery.
7. **Storage (product images)** — if the lost project also held Supabase Storage, restore it with the
   kit's `apps/api/scripts/region-move/copy-storage.mjs`, or re-point the image proxy. (Images are
   served through the API's `/img` proxy, so a storage move needs no app change.)
8. **Scheduled jobs** — they run on the leader instance via a database lease; they resume on their own
   once the database is back. Confirm from logs that the cutoff reminders / subscription cycle tick.

---

## 5. After the incident

- [ ] **Backlog drained** — `/health` `unsavedWrites` is `0`.
- [ ] **Reconcile payments** — Razorpay's **webhook leg is authoritative and replays**, so captures
      that happened during the outage reconcile themselves; spot-check recent orders against the
      Razorpay dashboard. (See `docs/razorpay-runbook.md`.)
- [ ] **Wallet integrity** — confirm no double-credit/refund around the recovery boundary.
- [ ] **Re-establish protection on the new primary** — turn PITR back on, confirm backups, and make a
      fresh cold copy to replace whichever one you consumed.
- [ ] **Write a short incident note** (what failed, when, the real RTO/RPO you measured) and fold any
      surprises back into this runbook.

---

## 6. Rehearsal — the restore drill (quarterly; never touches production)

The drill proves the backup restores **and** gives you your true RTO number. It is completely isolated
from production and from Tokyo.

1. In the Supabase console, **restore the latest Mumbai backup into a brand-new throwaway project**
   (name it `f2f-dr-drill-<date>`). **Do not** restore over production.
2. Point a **local** API or a scratch environment at the throwaway's connection string — **never
   production, never Tokyo**.
3. Run `apps/api/prisma/sql/verify-tables.sql` (Section 1 PASS, Section 2 empty) and a quick smoke
   test against it.
4. **Record the wall-clock time** from "start restore" to "smoke test passed" — that is your real RTO.
5. **Delete the throwaway project.** Done.

If the drill reveals the restore takes longer than the §1 RTO target, that is the finding — adjust the
target or the plan (e.g. PITR for a faster restore path).

---

## 7. The Tokyo cold copy — handling rules

- It is a **frozen, stale** copy. Using it as source C means **data loss back to the switch date**.
- **Keep it for at least a week** of clean Mumbai operation as a free safety net — there is no rush to
  delete it.
- **Before deleting**, take a final export/dump so even the fallback is preserved offline.
- **Deletion is the owner's action in the Supabase console.** Never modify, reset, pause, or delete
  Tokyo by script or tool — read-only only.
- Because nothing in the codebase points at Tokyo, once `/health` shows Mumbai and holds, Tokyo is
  genuinely idle; retiring it changes nothing about the running system.

---

## 8. Quick reference

| Thing | Value |
| --- | --- |
| Health check | `curl -s https://api.fooducia.in/health \| python3 -m json.tool` |
| Live DB selector | `DATABASE_URL` env on Render `f2f-api` (fallback `SUPABASE_URL`) |
| Region readout | `/health` → `dbRegionName` (`Mumbai` = `ap-south-1`) |
| Schema check | `apps/api/prisma/sql/verify-tables.sql` (read-only, in the Supabase SQL editor) |
| RLS apply | `pnpm --filter api db:rls` |
| Row-count parity / clone checks | `apps/api/scripts/region-move/{compare-db,verify-clone}.sh` |
| Storage copy | `apps/api/scripts/region-move/copy-storage.mjs` |
| Payments reconciliation | `docs/razorpay-runbook.md` (webhook leg is authoritative) |

---

### Who does what

- **Owner:** all Supabase-console actions (enable PITR, restore, create/delete projects, delete
  Tokyo) and the Render `DATABASE_URL` change + redeploy.
- **This runbook / tooling:** verification (`verify-tables.sql`, `compare-db.sh`), the schema/RLS
  scripts, and `/health` checks — none of which write to or delete a live database.
