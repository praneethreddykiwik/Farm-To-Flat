/**
 * Where the admin sweep runs. Both servers are started by Playwright itself (see
 * ../playwright.admin.config.ts) on this machine, on ports of their own so they never collide with
 * a `pnpm dev` already running on 4000 / 5173.
 */
import { randomBytes } from 'node:crypto';

export const API_PORT = Number(process.env.SWEEP_API_PORT || 4310);
export const ADMIN_PORT = Number(process.env.SWEEP_ADMIN_PORT || 5310);
export const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;
export const ADMIN_ORIGIN = `http://127.0.0.1:${ADMIN_PORT}`;

/**
 * The operator token for THIS run only. It is made up on the spot, handed to the in-memory API as
 * its ADMIN_TOKEN and to the browser as the signed-in credential, and is gone when the run ends. It
 * is never a real token and is never written to a file. Kept in the environment so the Playwright
 * workers (separate processes that load this module again) see the same value as the runner.
 */
if (!process.env.SWEEP_ADMIN_TOKEN)
  process.env.SWEEP_ADMIN_TOKEN = `sweep-${randomBytes(18).toString('hex')}`;
export const ADMIN_TOKEN = process.env.SWEEP_ADMIN_TOKEN;
