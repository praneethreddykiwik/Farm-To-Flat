/**
 * Tracker 15 Dec 2026, rows 170-171: the delivery round's date strip showed as a thin line when
 * the list below was long, and as tall stretched pills when it was empty.
 *
 * Cause: in React Native a ScrollView grows and shrinks like `flex: 1` by default. A horizontal
 * one sitting in a column beside another flexible view takes a share of the column's HEIGHT,
 * whatever its own content needs. Every horizontal strip must therefore keep its own height with
 * `flexGrow: 0` in its `style` — this test finds every horizontal ScrollView/FlatList in the app
 * and fails for any that does not.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../..', import.meta.url).pathname;
// The photo search is being changed in a separate piece of work; its rail sits inside a sheet
// with its own fixed layout. Remove this line when that work lands and the rail has flexGrow: 0.
const OWNED_ELSEWHERE = new Set(['src/components/LensResult.js']);

function files(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '__tests__') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** The text of a JSX opening tag starting at `i`, up to its closing `>` outside any `{…}`. */
function openingTag(src, i) {
  let depth = 0;
  for (let j = i; j < src.length; j += 1) {
    const c = src[j];
    if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    else if (c === '>' && depth === 0 && src[j - 1] !== '=') return src.slice(i, j + 1);
  }
  return src.slice(i);
}

/** The body of `name: { … }` inside the file's StyleSheet, if any. */
function styleBody(src, name) {
  const m = new RegExp(`\\n\\s*${name}:\\s*\\{`).exec(src);
  if (!m) return '';
  let depth = 0;
  for (let j = m.index + m[0].length - 1; j < src.length; j += 1) {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}' && --depth === 0) return src.slice(m.index, j + 1);
  }
  return '';
}

function horizontalStrips() {
  const found = [];
  for (const file of [...files(join(ROOT, 'app')), ...files(join(ROOT, 'src'))]) {
    const rel = relative(ROOT, file);
    const src = readFileSync(file, 'utf8');
    const re = /<(?:Animated\.)?(?:ScrollView|FlatList|SectionList)\b/g;
    let m;
    while ((m = re.exec(src))) {
      const tag = openingTag(src, m.index);
      if (!/\bhorizontal\b(?!\s*=\s*\{false\})/.test(tag)) continue;
      const style = /\sstyle=\{([\s\S]*?)\}\s*(?:\w+=|\/?>)/.exec(tag)?.[1] || '';
      const named = /styles\.(\w+)/g;
      let body = style;
      let n;
      while ((n = named.exec(style))) body += styleBody(src, n[1]);
      found.push({ where: `${rel}:${src.slice(0, m.index).split('\n').length}`, rel, body });
    }
  }
  return found;
}

describe('horizontal strips keep their own height', () => {
  const strips = horizontalStrips();

  it('finds the strips (so a broken search cannot pass by finding none)', () => {
    expect(strips.length).toBeGreaterThanOrEqual(7);
    expect(strips.some((s) => s.rel === 'app/staff/fulfilment.js')).toBe(true);
  });

  it('every horizontal ScrollView/FlatList has flexGrow: 0 in its style', () => {
    const bad = strips
      .filter((s) => !OWNED_ELSEWHERE.has(s.rel))
      .filter((s) => !/flexGrow:\s*0\b/.test(s.body))
      .map((s) => s.where);
    expect(bad).toEqual([]);
  });
});
