/**
 * Every area's translation table, checked the same way (3 Dec 2026).
 *
 * What this protects: no line is missing in Hindi or Telugu, a {placeholder} such as {amount} is
 * never lost in translation, two areas never define the same key (the later one would silently
 * change a sentence somewhere else), and no screen asks for a key that does not exist — which
 * would print the key's name on the customer's screen.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { AREA_STRINGS, t, tMsg } from '../lib/i18n.js';

const root = new URL('../..', import.meta.url).pathname;
const holes = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
const mainSource = readFileSync(join(root, 'src/lib/i18n.js'), 'utf8');

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') sources(p, out);
    } else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

describe('translation tables for every area', () => {
  for (const [area, table] of Object.entries(AREA_STRINGS)) {
    const keys = Object.keys(table.en);

    it(`${area}: every line exists in Hindi and Telugu, in its own script`, () => {
      expect(Object.keys(table.hi).sort()).toEqual([...keys].sort());
      expect(Object.keys(table.te).sort()).toEqual([...keys].sort());
      for (const k of keys) {
        expect(/[ऀ-ॿ]/.test(table.hi[k]), `hi ${k}`).toBe(true);
        expect(/[ఀ-౿]/.test(table.te[k]), `te ${k}`).toBe(true);
      }
    });

    it(`${area}: every {placeholder} survives translation`, () => {
      for (const k of keys) {
        expect(holes(table.hi[k]), `hi ${k}`).toBe(holes(table.en[k]));
        expect(holes(table.te[k]), `te ${k}`).toBe(holes(table.en[k]));
      }
    });

    it(`${area}: no key is also in the main table`, () => {
      for (const k of keys) expect(new RegExp(`^\\s+${k}:`, 'm').test(mainSource), k).toBe(false);
    });
  }

  it('no two areas define the same key', () => {
    const seen = new Map();
    for (const [area, table] of Object.entries(AREA_STRINGS))
      for (const k of Object.keys(table.en)) {
        expect(seen.get(k), `${k} in ${area} and ${seen.get(k)}`).toBeUndefined();
        seen.set(k, area);
      }
  });

  it('no screen asks for a key that does not exist', () => {
    const missing = [];
    for (const file of [...sources(join(root, 'app')), ...sources(join(root, 'src'))]) {
      const text = readFileSync(file, 'utf8');
      // A key whose English is the key itself ("items") still differs in Hindi.
      for (const m of text.matchAll(/\b(?:t|tr)\(\s*'([A-Za-z][\w]*)'\s*[,)]/g))
        if (t(m[1], 'en') === m[1] && t(m[1], 'hi') === m[1])
          missing.push(`${m[1]} (${file.slice(root.length)})`);
    }
    expect(missing).toEqual([]);
  });

  it('translates a sentence helper code returned in English, and leaves anything else alone', () => {
    expect(tMsg('Enter all 10 digits', 'en')).toBe('Enter all 10 digits');
    expect(tMsg('Enter all 10 digits', 'te')).toBe(t('libMobileShort', 'te'));
    expect(tMsg('Enter all 10 digits', 'hi')).toBe(t('libMobileShort', 'hi'));
    expect(tMsg('A message from the server', 'te')).toBe('A message from the server');
    expect(tMsg(undefined, 'te')).toBe(undefined);
  });
});
