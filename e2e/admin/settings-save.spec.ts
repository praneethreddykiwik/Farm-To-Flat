import { test, expect } from '@playwright/test';

/**
 * A small save must not blank the page.
 *
 * Tracker, 4 Dec 2026: after a save, pages re-read their data and — while that was on its way —
 * swapped everything on screen for the grey loading placeholder, so the form the operator had just
 * used vanished and came back. On a slow connection that is a second or two of an empty page after
 * every save. The fix keeps what is on screen until the fresh copy lands (lib/useApi.js); this
 * holds the re-read back on purpose and checks the form is still there the whole time.
 */
test('saving on Settings keeps the page on screen while it re-reads', async ({ page }) => {
  await page.goto('/settings');
  const phone = page.locator('main input[type="tel"]');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(phone, 'the Support contact form did not load').toBeVisible();

  // From here on, the re-read of this page's data takes a second and a half — a slow connection.
  const SUPPORT = '**/api/v1/admin/support';
  let heldBack = 0;
  await page.route(SUPPORT, async (route) => {
    if (route.request().method() === 'GET') {
      heldBack += 1;
      await new Promise((r) => setTimeout(r, 1_500));
    }
    await route.continue();
  });

  // The small save: a made-up support phone number.
  const before = await phone.inputValue();
  const next = before === '9000000199' ? '9000000198' : '9000000199';
  await phone.fill(next);
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/admin/support') && r.request().method() === 'PATCH',
  );
  const reread = page.waitForResponse(
    (r) => r.url().endsWith('/api/v1/admin/support') && r.request().method() === 'GET',
  );
  await save.click();
  expect((await saved).status(), 'the save itself failed').toBe(200);

  // While the fresh copy is on its way: the form stays, with what was typed, and no placeholder.
  let looks = 0;
  let done = false;
  reread.then(
    () => {
      done = true;
    },
    () => {}, // the test ended first: the checks below have already said why
  );
  while (!done) {
    expect(await phone.count(), 'the form disappeared while the page re-read its data').toBe(1);
    expect(
      await page.locator('main .skeleton').count(),
      'the page fell back to its loading placeholder',
    ).toBe(0);
    expect(await phone.inputValue()).toBe(next);
    looks += 1;
    await page.waitForTimeout(100);
  }
  expect(heldBack, 'the page never re-read its data after the save').toBeGreaterThan(0);
  expect(looks, 'the re-read was too quick to observe').toBeGreaterThan(5);

  // And once it lands, the saved value is what is shown.
  await expect(phone).toHaveValue(next);
  await expect(page.locator('.toast')).toContainText('Support contact updated');
});
