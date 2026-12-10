/**
 * Rapture7 row 39b — load story cards from the Product Story Sheet (v4) in one go.
 *
 * The operator copies the "Stories" tab, header row included, and pastes it into Admin. Cells
 * arrive tab-separated (what Google Sheets and Excel put on the clipboard). Only rows someone has
 * approved are loaded: the sheet's "Approved by" column must be filled in. Nothing here saves —
 * the route checks every card with the same rules as the one-at-a-time editor and saves on a
 * second, deliberate press.
 */
import { STORY_PHRASES } from './knowledge.js';

/** Lower case, one space, the sheet's bullets and dashes read the same as the phrase list's. */
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[·•|–—-]/g, ' · ')
    .replace(/[“”"’']/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Which column holds what, by the words in its header (the circled numbers are ignored).
 * @type {Array<[string, (h: string) => boolean]>}
 */
const COLUMNS = [
  ['item', (h) => h.includes('item') && h.includes('english')],
  ['oneLiner', (h) => h.includes('one line')],
  ['good', (h) => h.includes('good for you')],
  ['source', (h) => h.includes('source')],
  ['cookHome', (h) => h.includes('cook it') && h.includes('home')],
  ['cookQuick', (h) => h.includes('cook it') && h.includes('quick')],
  ['keep', (h) => h.includes('keep it')],
  ['goesWith', (h) => h.includes('goes with')],
  ['badge', (h) => h.includes('harvested overnight')],
  ['season', (h) => h.includes('season')],
  ['status', (h) => h === 'status'],
  ['approvedBy', (h) => h.includes('approved by')],
];

/** "Palak pappu · 25 min" → { dish: 'Palak pappu', mins: 25 }. */
export function parseCookIt(cell) {
  const t = String(cell ?? '').trim();
  if (!t) return null;
  const m = t.match(/^(.*?)[\s,·•–—-]*(\d{1,3})\s*(?:min(?:ute)?s?|m)?\.?\s*$/i);
  if (!m) return { dish: t, mins: null };
  return { dish: m[1].trim() || null, mins: Number(m[2]) };
}

/** A "Good for you" cell → the phrase list's own wording, or the cell as typed (then refused). */
export function matchPhrase(cell) {
  const t = String(cell ?? '').trim();
  if (!t) return null;
  return STORY_PHRASES.find((p) => norm(p) === norm(t)) || t;
}

const splitNames = (cell) =>
  String(cell ?? '')
    .split(/[,;·•\n/]|\s+and\s+|\s*&\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * The sheet's rows, read. Returns { rows } or { error } when the header row is missing.
 * Each row: { line, item, approved, fields, goesWithNames, notes } — line is the pasted line number.
 */
export function parseStorySheet(text) {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  const headerAt = lines.findIndex((l) => l.split('\t').some((c) => COLUMNS[0][1](norm(c))));
  if (headerAt < 0)
    return {
      error:
        'Paste the header row too: the line with “Item (English)”, “One line”, “Good for you”…',
    };
  const heads = lines[headerAt].split('\t').map(norm);
  /** @type {Record<string, number[]>} */
  const at = {};
  heads.forEach((h, i) => {
    const hit = COLUMNS.find(([, test]) => test(h));
    if (hit) (at[hit[0]] ||= []).push(i);
  });
  const rows = [];
  for (let n = headerAt + 1; n < lines.length; n++) {
    const cells = lines[n].split('\t');
    const cell = (key, k = 0) => {
      const i = at[key]?.[k];
      return i === undefined ? '' : String(cells[i] ?? '').trim();
    };
    const item = cell('item');
    if (!item) continue;
    const good = (at.good || []).map((_, k) => matchPhrase(cell('good', k))).filter(Boolean);
    const cookIt = [parseCookIt(cell('cookHome')), parseCookIt(cell('cookQuick'))].filter(Boolean);
    const badge = cell('badge');
    /** Only cells that hold something: an empty cell leaves what is saved alone. */
    const fields = {};
    if (cell('oneLiner')) fields.oneLiner = cell('oneLiner');
    if (good.length) fields.goodForYou = good;
    if (cookIt.length) fields.cookIt = cookIt;
    if (cell('keep')) fields.keep = cell('keep');
    if (cell('season')) fields.season = cell('season');
    if (cell('source')) fields.source = cell('source');
    if (/^(y|yes|true)$/i.test(badge)) fields.harvestBadge = true;
    else if (/^(n|no|false)$/i.test(badge)) fields.harvestBadge = false;
    rows.push({
      line: n + 1,
      item,
      status: cell('status') || null,
      approved: !!cell('approvedBy'),
      fields,
      goesWithNames: splitNames(cell('goesWith')),
    });
  }
  return { rows };
}

/**
 * A name from the sheet → one product. Exact name first, then the name before a bracket
 * ("Spinach (Palak)"), then a whole-word match — but only when exactly one product fits.
 * @returns {{ product?: any, problem?: string }}
 */
export function findProduct(name, products) {
  const want = norm(name);
  const base = (p) => norm(String(p.name).replace(/\s*\(.*\)\s*$/, ''));
  const tries = [
    (p) => norm(p.name) === want,
    (p) => base(p) === want,
    (p) =>
      new RegExp(`(^| )${want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(norm(p.name)),
  ];
  for (const t of tries) {
    const hits = products.filter(t);
    if (hits.length === 1) return { product: hits[0] };
    if (hits.length > 1)
      return {
        problem: `“${name}” matches ${hits.length} products (${hits
          .slice(0, 3)
          .map((p) => p.name)
          .join(', ')}). Use the exact product name.`,
      };
  }
  return { problem: `No product is called “${name}”.` };
}
