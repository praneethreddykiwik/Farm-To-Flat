/**
 * Rapture7 row 39b — story cards loaded from the Product Story Sheet in one paste. Approved rows
 * only, checked by the same rules as the one-card editor, saved only on a second press.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/index.js';
import {
  STORY_PHRASES,
  getKnowledgeOverride,
  replaceKnowledgeOverrides,
  setKnowledgeOverride,
  setKnowledgeTableReady,
} from '../src/lib/knowledge.js';
import { _memoryTrail } from '../src/lib/audit.js';
import { findProduct, parseCookIt, parseStorySheet } from '../src/lib/story-import.js';
import { listProducts } from '../src/store.js';

const TOKEN = process.env.ADMIN_TOKEN || 'test-admin-token';
process.env.ADMIN_TOKEN = TOKEN;
const imp = (text, apply) =>
  request(app)
    .post('/api/v1/admin/products/knowledge/import')
    .set('x-admin-token', TOKEN)
    .send({ text, apply });

const HEAD = [
  '#',
  'Item (English)',
  'Telugu name (shown second)',
  '③ One line (≤10 words)',
  '④ Good for you 1',
  '④ Good for you 2',
  '④ Good for you 3',
  'Source for the benefits (off screen)',
  '⑤ Cook it: home dish and time',
  '⑤ Cook it: quick idea and time',
  '⑥ Keep it',
  '⑦ Goes with (2–3 items)',
  'Harvested overnight badge? (Y/N)',
  'Best season',
  'Status',
  'Writer',
  'Approved by',
].join('\t');
const row = (o) =>
  [
    '1',
    o.item,
    'x',
    o.oneLiner ?? 'The leafy green Telugu kitchens start with.',
    o.g1 ?? 'Folate - helps make red blood cells',
    o.g2 ?? STORY_PHRASES[0],
    '',
    'IFCT 2017',
    o.cook ?? 'Palakura pappu · 25 min',
    'Garlic fry, 10 mins',
    'Dry cloth, in the fridge, 2 to 3 days.',
    o.goes ?? '',
    o.badge ?? 'Y',
    'Nov–Feb',
    o.status ?? 'Checked',
    'Rapture7',
    o.approved ?? 'Sunny',
  ].join('\t');
const sale = () => listProducts().filter((p) => p.isActive !== false);

beforeEach(() => {
  replaceKnowledgeOverrides([]);
  setKnowledgeTableReady(true);
});

describe('reading the sheet', () => {
  it('reads cook-it cells however the time is written', () => {
    expect(parseCookIt('Palak pappu · 25 min')).toEqual({ dish: 'Palak pappu', mins: 25 });
    expect(parseCookIt('Garlic fry, 10 mins')).toEqual({ dish: 'Garlic fry', mins: 10 });
    expect(parseCookIt('Raita 5')).toEqual({ dish: 'Raita', mins: 5 });
    expect(parseCookIt('Just a dish')).toEqual({ dish: 'Just a dish', mins: null });
    expect(parseCookIt('')).toBeNull();
  });

  it('maps the sheet’s phrase wording onto the list, and needs the header row', () => {
    const p = parseStorySheet(`${HEAD}\n${row({ item: 'Spinach' })}`);
    expect(p.rows[0].fields.goodForYou).toEqual([STORY_PHRASES[1], STORY_PHRASES[0]]);
    expect(p.rows[0].fields.cookIt).toHaveLength(2);
    expect(p.rows[0].fields.harvestBadge).toBe(true);
    expect(parseStorySheet(row({ item: 'Spinach' })).error).toMatch(/header row/);
  });

  it('a product name must point at exactly one product', () => {
    const ps = [{ name: 'Spinach (Palak)' }, { name: 'Red onion' }, { name: 'White onion' }];
    expect(findProduct('spinach', ps).product.name).toBe('Spinach (Palak)');
    expect(findProduct('Onion', ps).problem).toMatch(/matches 2 products/);
    expect(findProduct('Kale', ps).problem).toMatch(/No product/);
  });
});

describe('POST /admin/products/knowledge/import', () => {
  it('checks first and saves nothing; a second press saves, logs and serves the card', async () => {
    const [p, other] = sale();
    const text = `${HEAD}\n${row({ item: p.name, goes: other.name })}`;
    const check = await imp(text);
    expect(check.status).toBe(200);
    expect(check.body.counts).toMatchObject({ ready: 1, saved: 0 });
    expect(getKnowledgeOverride(p.id)).toBeFalsy();

    const before = _memoryTrail.length;
    const go = await imp(text, true);
    expect(go.body.counts).toMatchObject({ saved: 1, problem: 0 });
    const saved = getKnowledgeOverride(p.id).data;
    expect(saved.goesWith).toEqual([other.id]);
    expect(saved.cookIt).toEqual([
      { dish: 'Palakura pappu', mins: 25 },
      { dish: 'Garlic fry', mins: 10 },
    ]);
    const trail = _memoryTrail.slice(before);
    expect(trail.some((a) => a.action === 'PRODUCT_KNOWLEDGE_UPDATED' && a.target === p.id)).toBe(
      true,
    );
    const app_ = (await request(app).get(`/api/v1/catalog/${p.id}/knowledge`)).body.knowledge;
    expect(JSON.stringify(app_)).not.toContain('IFCT');

    expect((await imp(text, true)).body.counts).toMatchObject({ unchanged: 1, saved: 0 });
  });

  it('skips rows nobody approved, and refuses the editor’s problems row by row', async () => {
    const [a, b, c] = sale();
    const text = [
      HEAD,
      row({ item: a.name, approved: '' }),
      row({ item: b.name, g1: 'Cures colds' }),
      row({ item: c.name, goes: 'Nothing like this' }),
      row({ item: 'No such vegetable' }),
    ].join('\n');
    const r = await imp(text, true);
    expect(r.body.counts).toMatchObject({ skipped: 1, problem: 3, saved: 0 });
    const by = (i) => r.body.rows[i].problems.join(' ');
    expect(by(0)).toMatch(/Approved by/);
    expect(by(1)).toMatch(/phrase list/);
    expect(by(2)).toMatch(/Goes with/);
    expect(by(3)).toMatch(/No product/);
    for (const p of [a, b, c]) expect(getKnowledgeOverride(p.id)).toBeFalsy();
  });

  it('keeps what the sheet leaves blank, such as the long story and the recipe', async () => {
    const [p] = sale();
    setKnowledgeOverride(p.id, { story: 'Grown on the Shankarpally side.', best: 'Fresh' }, 't');
    const r = await imp(`${HEAD}\n${row({ item: p.name })}`, true);
    expect(r.body.counts.saved).toBe(1);
    expect(getKnowledgeOverride(p.id).data.story).toBe('Grown on the Shankarpally side.');
  });

  it('refuses the same product twice and a paste with no rows to read', async () => {
    const [p] = sale();
    const r = await imp(`${HEAD}\n${row({ item: p.name })}\n${row({ item: p.name })}`);
    expect(r.body.rows[1].problems[0]).toMatch(/earlier row/);
    expect((await imp('just some words')).status).toBe(422);
  });
});
