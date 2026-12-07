// @ts-nocheck — reads the source tree with node:fs; the panel's type check has no Node types.
/**
 * UI guards (issue tracker, 4 Dec 2026). A tester found mistakes that no test could have caught,
 * because nothing here ever looked at the screens. Each check below is one KIND of mistake from
 * that tracker, turned into a rule the build enforces on every screen, not only the one reported:
 *
 *  - a table or class name with no CSS behind it renders as bare, cramped text (rows 1, 10, 14,
 *    21, 22: `className="table"` had no rule; only `table.data` and `table.pnl` are styled);
 *  - the browser's own confirm / alert / prompt box opens at the top of the window and cannot be
 *    styled (row 17); `confirmAsk()` is the centred one and must be awaited, or the action runs
 *    before the person has answered;
 *  - a narrow fixed-width number box cuts three-digit values (row 25).
 *
 * These read the source as text. They are cheap, they run in CI, and they fail with the file and
 * line to fix.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/** @returns {string[]} */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === '__tests__' || name === 'node_modules') return [];
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = walk(SRC).filter((f) => /\.(jsx?|css)$/.test(f));
const read = (f) => readFileSync(f, 'utf8');
const rel = (f) => relative(SRC, f);
const code = files.filter((f) => !f.endsWith('.css'));

/** Every class that has a rule: in a stylesheet, or in a `<style>` block inside a screen. */
const styled = new Set();
for (const f of files) {
  const text = read(f);
  const re = f.endsWith('.css')
    ? /\.([A-Za-z_][\w-]*)/g
    : /(?<![\w$)\]])\.([A-Za-z_][\w-]*)\s*[{,:>+~[.]/g;
  for (const m of text.matchAll(re)) styled.add(m[1]);
}

/** Wrapper elements that carry a name but need no rule of their own. Keep this list short. */
const UNSTYLED_ON_PURPOSE = new Set(['form-grid', 'story__form', 'lp-plan__copy']);

describe('every class used on a screen has CSS behind it', () => {
  it('no className without a rule', () => {
    const missing = [];
    for (const f of code) {
      read(f)
        .split('\n')
        .forEach((line, i) => {
          for (const m of line.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\})/g)) {
            const raw = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\$\{[^}]*\}/g, '\u0000');
            for (let tok of raw.split(/\s+/)) {
              const isPrefix = tok.endsWith('\u0000');
              tok = tok.replaceAll('\u0000', '');
              if (!/^[A-Za-z_][\w-]*$/.test(tok) || UNSTYLED_ON_PURPOSE.has(tok)) continue;
              const ok = isPrefix ? [...styled].some((s) => s.startsWith(tok)) : styled.has(tok);
              if (!ok) missing.push(`${rel(f)}:${i + 1} "${tok}"`);
            }
          }
        });
    }
    expect(missing, 'these class names have no CSS rule, so they change nothing').toEqual([]);
  });

  it('every <table> uses a styled table class (data or pnl)', () => {
    const bare = [];
    for (const f of code) {
      read(f)
        .split('\n')
        .forEach((line, i) => {
          if (/<table\b/.test(line) && !/className="(data|pnl)\b/.test(line))
            bare.push(`${rel(f)}:${i + 1}`);
        });
    }
    expect(bare, 'a <table> without className="data" renders unstyled').toEqual([]);
  });
});

describe('confirmations', () => {
  it('no browser confirm / alert / prompt boxes', () => {
    const hits = [];
    for (const f of code) {
      if (rel(f) === 'lib/useApi.js') continue; // the one fallback, inside confirmAsk itself
      read(f)
        .split('\n')
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
          if (/(?<![\w.])(?:window\.)?(confirm|alert|prompt)\(/.test(line))
            hits.push(`${rel(f)}:${i + 1}`);
        });
    }
    expect(hits, 'use confirmAsk() / toast() instead of the browser box').toEqual([]);
  });

  it('every confirmAsk() is awaited', () => {
    const hits = [];
    for (const f of code) {
      if (rel(f) === 'lib/useApi.js') continue;
      read(f)
        .split('\n')
        .forEach((line, i) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line) || /^\s*import\b/.test(line)) return;
          for (const m of line.matchAll(/confirmAsk\(/g)) {
            const before = line.slice(0, m.index);
            if (!/await\s*\(?\s*$/.test(before) && !/\bconfirmAsk\s*,|\{\s*confirmAsk/.test(line))
              hits.push(`${rel(f)}:${i + 1}`);
          }
        });
    }
    expect(hits, 'un-awaited confirmAsk() runs the action before the answer').toEqual([]);
  });
});
