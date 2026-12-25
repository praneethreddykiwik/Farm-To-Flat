# End-to-end & quality tooling

Five additive test layers that sit alongside the unit/integration suites (`pnpm test`). None of them
ship in the app; they test a running deployment or the database.

| Tool                 | What it checks                                                                                                                                                                                               | How to run                                                                                                                                                           | Target                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Playwright**       | Real browser clicks through pages; broken layouts, dead content, console errors                                                                                                                              | CI job `e2e` (every PR + push to main); locally `cd e2e && npm install && npm run install-browsers && npm test`                                                      | `E2E_BASE_URL` (default `https://fooducia.in`) — the public pages, or a **staging** deploy |
| **Admin page sweep** | Every admin page, tab and side panel with made-up data: no "undefined" / "NaN" / "null" / "₹-" / raw codes on screen, no unstyled table, no console error, no failed request; a save does not blank the page | CI job `admin-sweep` (every PR + push to main); locally `pnpm test:admin-sweep` from the repo root (first time: `cd e2e && npm install && npm run install-browsers`) | **Nothing deployed.** It starts the API in memory and the admin panel on this machine      |
| **Lighthouse CI**    | Performance + accessibility scores on the public pages                                                                                                                                                       | GitHub Action `lighthouse` (PRs touching admin, weekly, manual); locally `npx @lhci/cli autorun --config=.lighthouserc.json`                                         | Live public URLs in `.lighthouserc.json`                                                   |
| **OWASP ZAP**        | Passive security baseline scan                                                                                                                                                                               | GitHub Action `zap-baseline` (**manual/weekly only**)                                                                                                                | `STAGING_URL` secret — **staging only**, the workflow refuses prod                         |
| **pgTAP**            | Formal Postgres invariants: RLS on every table, no anon writes                                                                                                                                               | `supabase test db`, or `psql "$DATABASE_URL" -f supabase/tests/database/security.test.sql` (needs the `pgtap` extension)                                             | A DB with the schema applied (local/staging)                                               |

## The admin page sweep (`admin/`)

Added after the 4 Dec 2026 issue tracker: 19 of its 25 issues were in the admin panel, and no test
could have caught them because nothing ever opened those pages with data in them.

- `playwright.admin.config.ts` starts two servers itself: the API with **no database** (so it runs
  in memory; every outside service is blanked) on port 4310, and the admin panel on port 5310. It
  signs the browser in with an operator token invented for that run.
- `admin/seed.ts` fills the API through its own routes with a made-up day: long names, an order in
  every state, a refund, a cash order, a coupon with no label, a complaint, a support ticket, an
  expense with a long note, a promoter, a counter session, a wallet with several entries, an
  account waiting to be deleted. It refuses to run against anything but an in-memory API on this
  machine.
- `admin/sweep.spec.ts` reads the list of pages **from the panel's router**
  (`apps/admin/src/App.jsx`), so a new page is covered the day it is added. On each page it walks
  the tabs, opens the first row's side panel, and applies the rules in `admin/screen.ts`.
- `admin/settings-save.spec.ts` makes one small save and checks the page stays on screen while it
  re-reads its data.

When it fails, the message names the page, the tab, and the words found, for example
`/orders, first row opened — a raw unit code (KG / BUNCH / PIECE) on screen: “…0.5 KG…”`. Fix the
screen; do not add an exception to the rule. To add a kind of mistake, add a rule to
`admin/screen.ts`. To add data, add it to `admin/seed.ts` and name a word from it in `SEEDED`.

## Notes & next steps

- **Playwright** currently covers the no-login public pages (privacy, terms, account-deletion) plus a
  mobile-overflow check. To test the operator console, add a `storageState` login fixture (a signed-in
  session) — there's a commented block in `tests/smoke.spec.ts` showing where.
- **ZAP** needs a `STAGING_URL` repo secret. Point it at the Render staging API / a Vercel preview,
  never `api.fooducia.in` / `fooducia.in` / `fooducia.health` — the workflow guard enforces this.
- **Lighthouse** gates accessibility at ≥0.90 (hard) and warns on performance/SEO so a slow third
  party never blocks a merge. Tune thresholds in `.lighthouserc.json`.
- **Playwright** runs in CI (the `e2e` job in `.github/workflows/ci.yml`) on every PR and push to
  main. By default it hits the read-only public pages; set a repo **variable** `E2E_BASE_URL` to
  point it at a Vercel preview / staging deploy for a fuller run. The HTML report uploads as a
  build artifact on failure.
- **Lighthouse / ZAP** stay on schedule / on-demand (they need external targets and are slower) —
  ZAP also needs the `STAGING_URL` secret.
