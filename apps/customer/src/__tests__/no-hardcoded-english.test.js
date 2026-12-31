/**
 * No customer-facing English typed straight into a screen (15 Dec 2026).
 *
 * Testers on Telugu kept finding whole screens in English (tracker rows 161, 163-166): sign-in,
 * the code screen, wallet, the household sheet, home. Each screen had its words typed in as
 * English instead of going through t(). This test reads every screen and component and fails on
 * text between tags, or in a label / title / placeholder / message, that is plain English and not
 * either (a) a sentence returned by helper code that tMsg() translates where it is shown, or (b) on the short reviewed list
 * below, each with its reason. A new screen written in English fails here before a tester sees it.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { LIB_STRINGS } from '../lib/i18n-lib.js';
import { AREA_STRINGS } from '../lib/i18n.js';

const root = new URL('../..', import.meta.url).pathname;

/** Whole files that are not customer screens, or that another piece of work owns. */
const SKIP_FILES = new Set([
  'src/api/mock/server.js', // test-only fake server
  'src/api/mock/data.js', // test-only fake data
  'src/components/PaymentSimulator.js', // shown only in development builds, never in a store build
  'app/staff/alerts.js', // operator console; alert wording comes from the server in English
  // Photo search: being changed by another piece of work (15 Dec); its strings are listed in the
  // hand-over note so they are translated there.
  'src/components/LensResult.js',
  'src/components/LensButton.js',
  'src/components/SearchBar.js',
]);

/** Single strings that are right in English in every language. */
const ALLOWED = new Set([
  'Fooducia', // brand name
  'MicroVibe', // the microgreens line brand name (wordmark) — a logo, same in every language
  'Microgreens', // the microgreens brand wordmark (MicrogreensLogo lockup) — a logo, same in every language
  'Groq', // AI provider names, shown to the owner
  'Gemini',
  'FARM-XXXXXXXX', // coupon code format
  'MGSUB-XXXX', // subscription coupon code format
  'Vivek Goud', // example name in the name field
  'English', // the language's own name in the language picker
  'English, हिंदी or తెలుగు', // the three language names, each in its own script
  'Alerts', // staff console tab: same operator console as alerts.js
  'shown ?', // part of a ternary, not text
  // Delivery window fallback names: shown through windowLabel(key, w, lang), which translates.
  'Morning',
  'Evening',
  // Staff role names: the server sends the same English names the admin panel uses; staff only.
  'Super admin',
  'Admin',
  'Procurement',
  'Fulfilment',
  // Live Activity / Dynamic Island buttons: the island card's look and text are fixed by the
  // owner (do not restyle the cards); the in-app sentences around them are translated.
  'Log it in the tracker',
  'Not yet',
  'You can log this meal once the day comes.',
]);

const TEXT = />([^<>{}]*?[A-Za-z]{3,}[^<>{}]*?)</gs;
const PROP =
  /\b(placeholder|accessibilityLabel|accessibilityHint|title|label|message|subtitle|hint|cta|confirmLabel|cancelLabel)=(["'])([^"']*?[A-Za-z]{3,}[^"']*?)\2/g;
const OBJ =
  /\b(title|label|message|subtitle|body|hint|placeholder|accessibilityLabel|text|cta):\s*(['`])([A-Z][^'`]*?[a-z]{2,}[^'`]*?)\2/g;
const CODE = /[=;(&|]|=>|\bconst\b|\breturn\b/;

function sources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') sources(p, out);
    } else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

const stripComments = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat(m.split('\n').length - 1))
    .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

/** Every English sentence some translation table already carries (tMsg, roleLabel, …). */
const translated = new Set(Object.values(LIB_STRINGS.en));
for (const table of Object.values(AREA_STRINGS))
  for (const v of Object.values(table.en)) translated.add(v);

function findEnglish() {
  const hits = [];
  const files = [...sources(join(root, 'app')), ...sources(join(root, 'src'))];
  for (const abs of files) {
    const rel = relative(root, abs);
    if (rel.startsWith('src/lib/i18n') || SKIP_FILES.has(rel)) continue;
    const helper = /^src\/(lib|api|features)\//.test(rel);
    const s = stripComments(readFileSync(abs, 'utf8'));
    const line = (i) => s.slice(0, i).split('\n').length;
    const add = (i, text) => {
      const words = text.split(/\s+/).join(' ').trim();
      if (!words || ALLOWED.has(words)) return;
      // Helper code (src/lib, src/api, slices) returns English that the screen passes through
      // tMsg(); a screen or component must call t() itself, so a copied sentence there still fails.
      if (helper && translated.has(words)) return;
      hits.push(`${rel}:${line(i)}  ${words}`);
    };
    for (const m of s.matchAll(TEXT)) {
      if (!m[1]) continue;
      const words = m[1].split(/\s+/).join(' ').trim();
      if (CODE.test(words) || (/^[\w.]+$/.test(words) && /^[a-z]/.test(words))) continue;
      add(m.index, words);
    }
    for (const m of s.matchAll(PROP)) add(m.index, m[3]);
    for (const m of s.matchAll(OBJ)) add(m.index, m[3]);
  }
  return { hits, files: files.length };
}

describe('screens show no untranslated English', () => {
  it('reads the whole app', () => {
    expect(findEnglish().files).toBeGreaterThan(100);
  });

  it('every customer-facing string goes through t() or a translation table', () => {
    expect(findEnglish().hits).toEqual([]);
  });

  // SearchBar (owned by the photo-search work) has an English default hint; every screen must pass
  // its own translated one. Home did not, so Telugu Home showed 'Search "tamata"…' (row 166).
  it('every search box is given a translated hint', () => {
    const uses = [...sources(join(root, 'app')), ...sources(join(root, 'src'))].flatMap((abs) => {
      const s = readFileSync(abs, 'utf8');
      return [...s.matchAll(/<SearchBar\b[\s\S]*?\/>/g)].map((m) => ({
        file: relative(root, abs),
        tag: m[0],
      }));
    });
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const u of uses) expect(u.tag, u.file).toMatch(/placeholder=\{t\(/);
  });
});
