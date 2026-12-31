import { defineConfig, devices } from '@playwright/test';
import { ADMIN_ORIGIN, ADMIN_PORT, ADMIN_TOKEN, API_ORIGIN, API_PORT } from './admin/env';

/**
 * The admin page sweep.
 *
 * The other config in this folder (playwright.config.ts) opens the public pages of a deployed site.
 * This one is different on purpose: it never touches a deployment. It starts the API here with no
 * database (so it runs entirely in memory), starts the admin panel against it, fills it with
 * made-up customers and orders, then opens every admin page and reads what is on screen.
 *
 *   npm run test:admin          (from this folder)
 *   pnpm test:admin-sweep       (from the repo root)
 */

/**
 * Everything that could connect the API to something real is blanked for this run, whatever is in
 * the developer's shell or in apps/api/.env (Node's env-file loader never overwrites a variable that
 * is already set, even to nothing). No database, no payment gateway, no WhatsApp or SMS, no file
 * storage, no error reporting, no AI keys. The seed also refuses to run unless /health says the
 * data is "in-memory".
 */
const OFF = Object.fromEntries(
  [
    'DATABASE_URL',
    'DIRECT_URL',
    'RAZORPAY_KEY_ID',
    'RAZORPAY_KEY_SECRET',
    'RAZORPAY_WEBHOOK_SECRET',
    'MSG91_AUTH_KEY',
    'MSG91_WA_NUMBER',
    'MSG91_WA_TEMPLATE_NAME',
    'MSG91_OTP_TEMPLATE_ID',
    'OTP_FALLBACK_SMS',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'STORAGE_DRIVER',
    'S3_BUCKET',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'SENTRY_DSN',
    'GROQ_API_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_CLIENT_ID',
    'ADMIN_GOOGLE_EMAILS',
    'ADMIN_REQUIRE_GOOGLE',
    'ADMIN_TOKEN_SUNSET',
    'ORIGIN_SHARED_SECRET',
    'CORS_ORIGIN',
    'RENDER',
  ].map((name) => [name, '']),
);

export default defineConfig({
  testDir: './admin',
  testMatch: /.*\.spec\.ts$/,
  globalSetup: './admin/global-setup.ts',
  // The pages only READ the made-up data, so several are open at once. (The one test that saves
  // changes the support phone number, which no other test looks at.)
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI
    ? [['github'], ['html', { open: 'never', outputFolder: 'playwright-report-admin' }]]
    : [['list']],
  outputDir: 'test-results-admin',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: ADMIN_ORIGIN,
    // A trace of a failed page, in CI only: writing the trace file stalls on Node 24+ with this
    // Playwright version, which turned a three-second failure into a one-minute hang locally.
    trace: process.env.CI ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    // Signed in before the first page loads, the way the panel itself remembers a sign-in: the
    // run's own throwaway operator token in this browser's storage. No sign-in screen is driven.
    storageState: {
      cookies: [],
      origins: [
        {
          origin: ADMIN_ORIGIN,
          localStorage: [
            {
              name: 'f2f.admin.cred',
              value: JSON.stringify({ kind: 'token', value: ADMIN_TOKEN }),
            },
          ],
        },
      ],
    },
  },
  projects: [
    {
      name: 'admin-sweep',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: [
    {
      // The API, in memory. Never reused: a fresh process is what guarantees an empty book.
      command: 'node src/index.js',
      cwd: '../apps/api',
      url: `${API_ORIGIN}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
      env: {
        ...OFF,
        NODE_ENV: 'development',
        ADMIN_TOKEN,
        PORT: String(API_PORT),
        HOST: '127.0.0.1',
      },
    },
    {
      // The admin panel's own dev server, with /api pointed at the API above.
      command: `pnpm exec vite --host 127.0.0.1 --port ${ADMIN_PORT} --strictPort`,
      cwd: '../apps/admin',
      url: `${ADMIN_ORIGIN}/admin`,
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'ignore',
      stderr: 'pipe',
      env: { ADMIN_API_PROXY: API_ORIGIN, VITE_API_URL: '', VITE_SENTRY_DSN: '' },
    },
  ],
});
