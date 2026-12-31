/**
 * The admin panel's pages, read from the panel's own router — never a list kept by hand here. A page
 * added to apps/admin/src/App.jsx is swept from the next run on without anyone remembering to.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const APP_JSX = resolve(__dirname, '../../apps/admin/src/App.jsx');

/** Every `<Route path="…">` inside the signed-in shell. */
export function routedPaths(source = readFileSync(APP_JSX, 'utf8')): string[] {
  const shell = source.slice(source.indexOf('function AdminShell'), source.indexOf('const PUBLIC'));
  return [...shell.matchAll(/<Route\s+path="([^"]+)"/g)].map((m) => m[1]);
}

/** The addresses the app treats as operator pages (`ADMIN_PATHS`): anything else is a 404. */
export function gatedPaths(source = readFileSync(APP_JSX, 'utf8')): string[] {
  const m = source.match(/const ADMIN_PATHS = new Set\(\[([\s\S]*?)\]\)/);
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
}

/**
 * The unit codes products are stored with (KG, BUNCH, PIECE, DOZEN, PACK), read from the database
 * schema so a unit added there is checked for on screen without anyone remembering to add it here.
 */
export function unitCodes(
  schema = readFileSync(resolve(__dirname, '../../apps/api/prisma/schema.prisma'), 'utf8'),
): string[] {
  const m = schema.match(/enum Unit \{([\s\S]*?)\}/);
  return m ? m[1].split(/\s+/).filter((w) => /^[A-Z_]+$/.test(w)) : [];
}
