// @ts-nocheck — reads App.jsx and Sidebar.jsx with node:fs; the panel's type check has no Node types.
/**
 * Every operator page must be reachable. App.jsx keeps two lists: the <Route> table and ADMIN_PATHS,
 * the addresses that open the console at all (anything else is a 404 on purpose). A page added to
 * one but not the other opens the "went off the farm" page, even from the side menu — which is what
 * happened to /bags and /leaderboard on 9 Dec 2026. The side menu must only point at real pages too.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const app = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8');
const sidebar = readFileSync(new URL('../components/Sidebar.jsx', import.meta.url), 'utf8');

const adminPaths = new Set(
  [
    ...(app.match(/const ADMIN_PATHS = new Set\(\[([\s\S]*?)\]\)/)?.[1] || '').matchAll(
      /'([^']+)'/g,
    ),
  ].map((m) => m[1]),
);
// Match `path="…"` anywhere in the <Route> opening tag, not only right after `<Route `: wrapping
// each element in <Guarded> makes Prettier reflow the tag across lines, which a single-line pattern
// would miss (it did, turning this whole check red while the lists were actually still in step).
const routes = [...app.matchAll(/<Route\b[^>]*?\bpath="([^"]+)"/g)].map((m) => m[1]);
const menu = [...sidebar.matchAll(/to: '([^']+)'/g)].map((m) => m[1]);

describe('operator console addresses', () => {
  it('finds both lists', () => {
    expect(adminPaths.size).toBeGreaterThan(20);
    expect(routes.length).toBeGreaterThan(20);
  });

  it('opens every page the router knows', () => {
    expect(routes.filter((r) => !adminPaths.has(r))).toEqual([]);
  });

  it('has a page for every address it opens', () => {
    expect([...adminPaths].filter((p) => !routes.includes(p))).toEqual([]);
  });

  it('only links the side menu to real pages', () => {
    expect(menu.length).toBeGreaterThan(10);
    expect(menu.filter((m) => !adminPaths.has(m) || !routes.includes(m))).toEqual([]);
  });
});
