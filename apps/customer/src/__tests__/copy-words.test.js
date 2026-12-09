/**
 * The words a customer may read (Rapture7 positioning, WP-5). The promise is "Harvested overnight.
 * At your door in the morning." These say something we cannot back, or were dropped on purpose:
 * "picked", "plucked" and "cut" for produce, a dawn harvest, "by breakfast", day counts, named farms,
 * "cheapest", "zero waste", "pick your hour".
 *
 * Checks by class, not by spot: every string literal and every piece of JSX text in the customer
 * app, the customer-facing API messages and the public site. Comments and identifiers are skipped.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url)); // apps/

const BANNED =
  /\b(picked|plucked|pluck)\b|\bcut (at dawn|that morning|on the morning)|nothing is cut|harvested at dawn|harvested (after|for|to) (you(r)? )?order|the evening you order|same[- ]morning|(by|before) breakfast|four days|zero waste|cheapest|pick your hour|chevella|shamshabad|araku|तोड़|तोड़/i;

/** Staff-only screens and data that is not marketing copy ("picked" there means packing). */
const SKIP = [
  /__tests__/,
  /customer\/src\/api\/mock\//,
  /customer\/app\/staff\//,
  /customer\/src\/lib\/(nutrition|cookbook)/,
];

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return walk(p);
    return /\.(js|jsx)$/.test(f) ? [p] : [];
  });
}

const FILES = [
  ...walk(join(ROOT, 'customer', 'app')),
  ...walk(join(ROOT, 'customer', 'src')),
  ...[
    'api/src/lib/notify.js',
    'api/src/lib/push.js',
    'api/src/lib/notify-whatsapp.js',
    'api/src/routes/growth.js',
    'admin/src/App.jsx',
    'admin/src/screens/Landing.jsx',
    'admin/src/screens/Join.jsx',
    'admin/index.html',
  ].map((f) => join(ROOT, f)),
].filter((f) => !SKIP.some((re) => re.test(relative(ROOT, f))));

/** What a reader can see: string literals and JSX/HTML text, with comments removed. */
function visibleText(src) {
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  const out = [];
  for (const m of code.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*)\1/g)) out.push(m[2]);
  for (const m of code.matchAll(/>([^<>{}]*[A-Za-zऀ-౿][^<>{}]*)</g)) out.push(m[1]);
  return out;
}

describe('customer-facing copy keeps to the promise (WP-5)', () => {
  it('scans a real set of files', () => {
    expect(FILES.length).toBeGreaterThan(100);
  });

  it('uses none of the dropped words anywhere a customer can read them', () => {
    const hits = [];
    for (const f of FILES) {
      for (const t of visibleText(readFileSync(f, 'utf8'))) {
        if (BANNED.test(t)) hits.push(`${relative(ROOT, f)}: ${t.trim().slice(0, 90)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('catches the old wording (the check itself works)', () => {
    const old = `<Text>Picked tonight.</Text> const a = 'at the door by breakfast';`;
    expect(visibleText(old).filter((t) => BANNED.test(t))).toHaveLength(2);
    expect(visibleText('// picked in a comment\nconst picked = 1;')).toEqual([]);
  });
});
