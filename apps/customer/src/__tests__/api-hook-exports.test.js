/**
 * Every hook a screen imports from src/api/api.js must be exported by it. A missing one is
 * `undefined` at runtime, and the screen crashes the moment it renders (found 9 Dec 2026:
 * the order screen imported useRemoveItemsFromOrderMutation, which was never exported).
 * Checked by reading the files, so no screen has to render for it to be caught.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const apiSrc = fs.readFileSync(path.join(root, 'src/api/api.js'), 'utf8');
const exported = new Set(
  [...apiSrc.matchAll(/export const \{([\s\S]*?)\}\s*=/g)]
    .flatMap((m) => m[1].split(','))
    .map((s) => s.replace(/\/\/.*$/gm, '').trim())
    .filter(Boolean),
);
for (const m of apiSrc.matchAll(/export (?:const|function) (\w+)/g)) exported.add(m[1]);

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'node_modules' || d.name === '__tests__' ? [] : files(p);
    return /\.(js|jsx|ts|tsx)$/.test(d.name) ? [p] : [];
  });
}

describe('API hook imports', () => {
  it('every hook imported from src/api/api is exported', () => {
    const missing = [];
    for (const f of [...files(path.join(root, 'app')), ...files(path.join(root, 'src'))]) {
      const src = fs.readFileSync(f, 'utf8');
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]*\/api\/api)['"]/g))
        for (const name of m[1]
          .split(',')
          .map((s) => s.trim().split(/\s+as\s+/)[0])
          .filter(Boolean))
          if (!exported.has(name)) missing.push(`${path.relative(root, f)}: ${name}`);
    }
    expect(missing).toEqual([]);
  });
});
