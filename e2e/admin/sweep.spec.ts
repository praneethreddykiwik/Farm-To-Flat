import { test, expect, type Page } from '@playwright/test';
import { gatedPaths, routedPaths, unitCodes } from './routes';
import { junkOn, readScreen } from './screen';
import { SEEDED } from './seed';

/**
 * The admin page sweep.
 *
 * Opens every page in the operator panel against an API full of made-up data (see seed.ts), and on
 * each one: waits for it to finish loading, walks its tabs, opens the first row's side panel where
 * there is one, and fails if anything on screen is junk — "undefined", "NaN", "null", "₹-1,850",
 * "[object Object]", "Invalid Date", a raw code such as KG, a table with no styling — or if the
 * browser logged an error or a request to the API failed.
 *
 * Why it exists: on 4 Dec 2026 testers logged 25 issues, 19 of them in this panel, and no test
 * could have caught one of them because nothing ever opened these pages with data in them. Doing
 * exactly this by hand found two more in a few minutes.
 *
 * The list of pages is read from the panel's own router (routes.ts), so a new page is covered the
 * day it is added.
 */

const PAGES = routedPaths();
const UNITS = unitCodes();

/**
 * Made-up data that must be on the page that is meant to show it (on any of its tabs or panels).
 * Without this the sweep could go green by reading empty pages: no data, no junk.
 */
const MUST_SHOW: Record<string, string[]> = {
  '/orders': [SEEDED.customer],
  '/customers': [SEEDED.customer, SEEDED.leaving],
  '/coupons': [SEEDED.coupon],
  '/demand': [SEEDED.area],
  '/growth': [SEEDED.promoter, SEEDED.waitlist],
  '/finance': [SEEDED.vendor],
  '/report': [SEEDED.link, SEEDED.sessionNote],
  '/feedback': [SEEDED.review, SEEDED.complaint],
  '/complaints': [SEEDED.review, SEEDED.complaint],
  '/tickets': [SEEDED.ticket],
  '/wallets': [SEEDED.walletOwner],
};

/**
 * Tab bars that are not built with the shared <Tabs> (which the sweep finds by role="tab" on every
 * page). Only buttons that switch what is shown belong here — never one that saves something.
 */
const EXTRA_TAB_BUTTONS: Record<string, string> = {
  '/tickets': 'main button.daypill',
  '/feedback': 'main button.daypill',
  '/complaints': 'main button.daypill',
  '/alerts': 'main button[aria-pressed]',
};

/** A 1×1 transparent PNG: stands in for product photos, which live on other people's servers. */
const BLANK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

type Trouble = {
  console: string[];
  requests: string[];
  /** Calls to the API that have been sent and not answered yet. */
  waiting: Set<unknown>;
  /** How many calls to the API this page made (for the report). */
  calls: number;
};

/** Listen for what staff would never see but a developer must: console errors, failed API calls. */
async function watch(page: Page): Promise<Trouble> {
  const trouble: Trouble = { console: [], requests: [], waiting: new Set(), calls: 0 };
  const isApi = (url: string) => new URL(url).pathname.startsWith('/api/');
  page.on('request', (r) => {
    if (!isApi(r.url())) return;
    trouble.waiting.add(r);
    trouble.calls += 1;
  });
  page.on('requestfinished', (r) => trouble.waiting.delete(r));
  page.on('requestfailed', (r) => trouble.waiting.delete(r));
  page.on('console', (m) => {
    if (m.type() === 'error') trouble.console.push(m.text());
  });
  page.on('pageerror', (e) => trouble.console.push(String(e)));
  page.on('response', (r) => {
    const url = new URL(r.url());
    if (url.pathname.startsWith('/api/') && r.status() >= 400)
      trouble.requests.push(`${r.request().method()} ${url.pathname} → ${r.status()}`);
  });
  // The sweep must not depend on the internet. Anything off this machine is answered here: a blank
  // picture for an image, an empty reply for the rest.
  await page.route(
    (url) => !['127.0.0.1', 'localhost'].includes(url.hostname),
    (route) =>
      route.request().resourceType() === 'image'
        ? route.fulfill({ status: 200, contentType: 'image/png', body: BLANK_PNG })
        : route.fulfill({ status: 200, contentType: 'text/plain', body: '' }),
  );
  return trouble;
}

/**
 * Wait until the page has stopped loading AND stopped changing: no call to the API still out, no
 * grey loading placeholder, and the same text on screen twice in a row (numbers count up on
 * arrival). Watching the page's own requests is much quicker than waiting for the network to go
 * quiet for half a second after every click.
 */
async function settle(page: Page, trouble: Trouble) {
  let last: string | null = null;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    await page.waitForTimeout(120);
    if (trouble.waiting.size > 0) {
      last = null;
      continue;
    }
    const now = await page.evaluate(() =>
      document.querySelector('.skeleton') ? null : document.body.innerText,
    );
    if (now !== null && now === last) return;
    last = now;
  }
  throw new Error(
    trouble.waiting.size
      ? 'the page was still waiting on the API after 15 seconds'
      : 'the page was still loading or changing after 15 seconds',
  );
}

/** What one page's sweep collects as it goes. */
type Notes = {
  /** Everything wrong that was seen, each with where it was seen. */
  findings: string[];
  /** Every view that was read ("/orders, first row opened"), for the report. */
  read: string[];
  /** All the text that was on screen across those views. */
  seen: string;
  trouble: Trouble;
};

/** Read the screen and note anything wrong with it under a label saying where we were. */
async function inspect(page: Page, where: string, notes: Notes) {
  await settle(page, notes.trouble);
  const screen = await readScreen(page);
  notes.read.push(`${where} (${screen.text.length} characters)`);
  notes.seen += `\n${screen.text}\n${screen.fields.join('\n')}`;
  for (const junk of junkOn(screen, UNITS)) notes.findings.push(`${where} — ${junk}`);
}

/**
 * Buttons on a page (not in a row) that open a side panel which only shows things. Looked up by the
 * words on the button. Never a button that saves, sends or deletes.
 */
const PANEL_BUTTONS: Record<string, RegExp[]> = {
  '/customers': [/^Scheduled deletions/],
};

/** Read a side panel that has just been asked for, then close it. False if none opened. */
async function readPanel(page: Page, where: string, notes: Notes): Promise<boolean> {
  const drawer = page.locator('aside.drawer[role="dialog"]');
  const opened = await drawer
    .first()
    .waitFor({ state: 'visible', timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (!opened) return false;
  await inspect(page, where, notes);
  await drawer.first().getByRole('button', { name: 'Close' }).click();
  await expect(drawer, 'the side panel did not close').toHaveCount(0);
  return true;
}

/**
 * Open the first row's side panel, if this view has rows that open one: a row that is itself
 * clickable (Orders, Catalog, Customers…), a row with an Edit button (Finance, Growth…), or a card
 * on the delivery board. Opening and closing only — nothing inside the panel is pressed.
 */
async function openFirstRow(page: Page, where: string, notes: Notes) {
  const row = page.locator('main table tbody tr').first();
  if (await row.count()) {
    const rowOpens = await row.evaluate(
      (tr) => getComputedStyle(tr).cursor === 'pointer' || tr.classList.contains('demand__row'),
    );
    const edit = row.getByRole('button', { name: /^edit\b/i }).first();
    if (rowOpens) await row.dispatchEvent('click');
    else if (await edit.count()) await edit.click();
    if (rowOpens || (await edit.count())) {
      // A row that only selects something in place opens no panel; that is fine.
      await readPanel(page, `${where}, first row opened`, notes);
      return;
    }
  }
  const card = page.locator('main .ocard:not(.commcard)').first();
  if (await card.count()) {
    await card.click();
    await readPanel(page, `${where}, first card opened`, notes);
  }
}

/** One view of a page: read it, then open its first row. */
async function sweepView(page: Page, where: string, notes: Notes, path: string) {
  await inspect(page, where, notes);
  await openFirstRow(page, where, notes);
  for (const name of PANEL_BUTTONS[path] || []) {
    const button = page.locator('main').getByRole('button', { name }).first();
    if ((await button.count()) === 0) continue;
    await button.click();
    await readPanel(
      page,
      `${where}, “${((await button.textContent()) || '').trim()}” opened`,
      notes,
    );
  }
}

test.describe('admin page sweep', () => {
  test('the list of pages comes from the panel and is not empty', () => {
    // The router and the sign-in gate each keep a list of operator pages. If they drift apart a
    // page either cannot be reached or skips the gate; either way this sweep would be reading the
    // wrong thing.
    expect(PAGES.length, 'no <Route> found in apps/admin/src/App.jsx').toBeGreaterThan(15);
    expect([...PAGES].sort()).toEqual([...gatedPaths()].sort());
    expect(UNITS, 'no unit codes found in apps/api/prisma/schema.prisma').toEqual(
      expect.arrayContaining(['KG', 'BUNCH', 'PIECE']),
    );
  });

  for (const path of PAGES) {
    test(`${path} shows no junk`, async ({ page }, testInfo) => {
      const trouble = await watch(page);
      const notes: Notes = { findings: [], read: [], seen: '', trouble };

      await page.goto(path);
      // Signed in and on the panel — not bounced to the sign-in screen or the 404 page.
      await expect(page.locator('.shell main.main'), 'the admin panel did not open').toBeVisible();
      await settle(page, trouble);
      await expect(
        page.locator('main.main'),
        'the page is empty once loading has finished',
      ).not.toBeEmpty();

      // The page as it opens, then each of its tabs in turn.
      await sweepView(page, path, notes, path);
      const tabs = page.locator('main [role="tab"]');
      const tabCount = await tabs.count();
      for (let i = 0; i < tabCount; i += 1) {
        const tab = tabs.nth(i);
        const name = ((await tab.textContent()) || `tab ${i + 1}`).trim();
        if ((await tab.getAttribute('aria-selected')) !== 'true') {
          await tab.click();
          await sweepView(page, `${path} › ${name}`, notes, path);
        }
        const extra = EXTRA_TAB_BUTTONS[path];
        if (!extra) continue;
        const inner = page.locator(extra);
        for (let j = 0; j < (await inner.count()); j += 1) {
          const label = ((await inner.nth(j).textContent()) || '').trim();
          await inner.nth(j).click();
          await sweepView(page, `${path} › ${name} › ${label}`, notes, path);
        }
      }
      if (tabCount === 0 && EXTRA_TAB_BUTTONS[path]) {
        const inner = page.locator(EXTRA_TAB_BUTTONS[path]);
        for (let j = 0; j < (await inner.count()); j += 1) {
          const label = ((await inner.nth(j).textContent()) || '').trim();
          await inner.nth(j).click();
          await sweepView(page, `${path} › ${label}`, notes, path);
        }
      }

      await testInfo.attach('what was read', {
        body: `${notes.read.join('\n')}\n${trouble.calls} calls to the API`,
        contentType: 'text/plain',
      });
      const missing = (MUST_SHOW[path] || []).filter((words) => !notes.seen.includes(words));
      expect(
        missing,
        `made-up data that should be on ${path} but was not seen: ${missing.join(' | ')}`,
      ).toEqual([]);
      const { findings } = notes;
      expect(findings, `junk on screen:\n  ${findings.join('\n  ')}\n`).toEqual([]);
      expect(
        trouble.requests,
        `requests to the API that failed:\n  ${trouble.requests.join('\n  ')}\n`,
      ).toEqual([]);
      expect(
        trouble.console,
        `errors in the browser console:\n  ${trouble.console.join('\n  ')}\n`,
      ).toEqual([]);
    });
  }
});
