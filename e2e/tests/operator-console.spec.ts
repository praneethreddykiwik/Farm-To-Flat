import { test, expect, type Page } from '@playwright/test';

/**
 * Signed-in operator-console smoke — the authenticated counterpart to smoke.spec.ts, which only ever
 * hits logged-out public pages. This one boots the admin shell already signed in, so a real operator
 * view (the nav rail + a live destination) gets exercised, closing the "a signed-in page is never
 * tested" gap from the readiness review.
 *
 * It is LOCAL-ONLY by construction and can never touch production:
 *   - it runs only when E2E_BASE_URL points at a LOCAL admin dev server (localhost / 127.0.0.1), and
 *   - it needs E2E_ADMIN_TOKEN — the shared operator token your LOCAL api accepts (its ADMIN_TOKEN).
 * CI points E2E_BASE_URL at the public marketing site and sets neither, so this whole block skips
 * there. (The customer order/payment flow itself is a React Native app with no browser surface; its
 * end-to-end coverage lives in the api vitest suite — payment-verification, capture, money pentests.)
 *
 * Run locally:
 *   1. api, in-memory:  DATABASE_URL= NODE_ENV=development ADMIN_TOKEN=dev-admin-token \
 *                         node apps/api/src/index.js                       # :3000
 *   2. admin, pointed at it:  VITE_API_URL=http://localhost:3000 pnpm --filter admin dev   # :5173
 *   3. the test:  E2E_BASE_URL=http://localhost:5173 E2E_ADMIN_TOKEN=dev-admin-token \
 *                   npm --prefix e2e test -- operator-console
 */

const baseURL = process.env.E2E_BASE_URL || '';
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(baseURL);
const adminToken = process.env.E2E_ADMIN_TOKEN || '';

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

test.describe('operator console (signed in)', () => {
  test.skip(
    !isLocal || !adminToken,
    'local-only: set E2E_BASE_URL to a local admin dev server and E2E_ADMIN_TOKEN to its ADMIN_TOKEN',
  );

  // Seed the exact credential the real sign-in writes (apps/admin/src/lib/auth.js reads this shape),
  // before any app code runs, so the shell boots already signed in via the shared operator token.
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((token) => {
      window.localStorage.setItem('f2f.admin.cred', JSON.stringify({ kind: 'token', value: token }));
    }, adminToken);
  });

  test('the admin shell loads signed in, not on the sign-in gate', async ({ page }) => {
    const errors = trackConsoleErrors(page);
    const res = await page.goto('/', { waitUntil: 'networkidle' });
    expect(res?.status(), 'HTTP status for /').toBeLessThan(400);

    // Signed in, the operator nav rail renders (it does not exist on the sign-in gate)...
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    // ...with a real destination every role can see.
    await expect(page.getByRole('link', { name: /^Orders$/ }).first()).toBeVisible();

    // A render-time crash (bad import, null deref) still fails the signed-in shell, same as the
    // public smoke. Data-fetch noise against an empty local db is not asserted here on purpose.
    const fatal = errors.filter((e) => /is not a function|cannot read|is not defined|Unexpected/i.test(e));
    expect(fatal, `fatal console errors: ${fatal.join(' | ')}`).toHaveLength(0);
  });

  test('a signed-in operator can open the Orders page', async ({ page }) => {
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.getByRole('link', { name: /^Orders$/ }).first().click();
    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByRole('heading', { name: /orders/i }).first()).toBeVisible();
  });
});
