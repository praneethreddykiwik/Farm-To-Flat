/**
 * Rapture7 WP-12 — the product story card: one line (≤10 words), 2–3 "Good for you" lines from
 * the phrase list word for word, two dishes with times, keep it, goes with (one tap each), the
 * harvested-overnight badge per item, a season, 50 words at most, and a source the app never sees.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/index.js';
import {
  STORY_PHRASES,
  replaceKnowledgeOverrides,
  setKnowledgeTableReady,
} from '../src/lib/knowledge.js';
import { listProducts } from '../src/store.js';

const TOKEN = process.env.ADMIN_TOKEN || 'test-admin-token';
process.env.ADMIN_TOKEN = TOKEN;
const admin = (m, path) => request(app)[m](`/api/v1/admin${path}`).set('x-admin-token', TOKEN);
const inApp = async (id) =>
  (await request(app).get(`/api/v1/catalog/${id}/knowledge`)).body.knowledge;

const sale = () =>
  listProducts().filter(
    (p) => p.isActive !== false && (p.availability || 'AVAILABLE') === 'AVAILABLE',
  );
const CARD = (others) => ({
  oneLiner: 'The leafy green Telugu kitchens start with.',
  goodForYou: [STORY_PHRASES[1], STORY_PHRASES[3], STORY_PHRASES[0]],
  cookIt: [
    { dish: 'Palakura pappu', mins: 25 },
    { dish: 'Garlic fry', mins: 10 },
  ],
  keep: 'Dry cloth, in the fridge, 2 to 3 days.',
  goesWith: others,
  harvestBadge: true,
  season: 'Nov–Feb',
  source: 'IFCT 2017 (NIN-ICMR), checked by Praneeth',
});

beforeEach(() => {
  replaceKnowledgeOverrides([]);
  setKnowledgeTableReady(true);
});

describe('WP-12 story card', () => {
  it('saves the card; the app gets it with three names and one-tap items, never the source', async () => {
    const [p, a, b] = sale();
    const r = await admin('put', `/products/${p.id}/knowledge`).send(CARD([a.id, b.id]));
    expect(r.status).toBe(200);
    expect(r.body.storyPhrases).toHaveLength(12);
    const k = await inApp(p.id);
    expect(k.storyCard).toMatchObject({
      oneLiner: 'The leafy green Telugu kitchens start with.',
      harvestBadge: true,
      season: 'Nov–Feb',
      names: { en: p.name },
    });
    expect(k.storyCard.goodForYou).toHaveLength(3);
    expect(k.storyCard.cookIt[0]).toEqual({ dish: 'Palakura pappu', mins: 25 });
    expect(k.storyCard.goesWith.map((x) => x.id)).toEqual([a.id, b.id]);
    expect(k.storyCard.goesWith[0]).toHaveProperty('increment');
    expect(JSON.stringify(k)).not.toMatch(/IFCT|Praneeth/);
    // The badge can be switched off per item.
    await admin('put', `/products/${p.id}/knowledge`).send({
      ...CARD([a.id]),
      harvestBadge: false,
    });
    expect((await inApp(p.id)).storyCard.harvestBadge).toBe(false);
  });

  it('refuses words off the phrase list, long lines, too many words and unknown items', async () => {
    const [p, a] = sale();
    const save = (patch) =>
      admin('put', `/products/${p.id}/knowledge`).send({ ...CARD([a.id]), ...patch });
    const fails = async (patch, re) => {
      const r = await save(patch);
      expect(r.status).toBe(422);
      expect(JSON.stringify(r.body)).toMatch(re);
    };
    await fails({ goodForYou: ['Rich in iron · boosts immunity'] }, /phrase list/);
    await fails({ goodForYou: STORY_PHRASES.slice(0, 4) }, /at most three/);
    await fails(
      { oneLiner: 'one two three four five six seven eight nine ten eleven' },
      /10 words/,
    );
    await fails({ cookIt: [{ dish: 'Pappu', mins: null }] }, /cooking time/);
    await fails({ goesWith: ['nope'] }, /not a product/);
    await fails({ goesWith: [p.id] }, /itself/);
    await fails({ keep: Array(45).fill('word').join(' ') }, /words/);
    await fails({ oneLiner: 'A superfood that boosts immunity' }, /cannot be used/);
  });

  it('drops "Goes with" items that are not on sale today', async () => {
    const [p, a] = sale();
    const off = listProducts().find(
      (x) => x.isActive === false || x.availability === 'OUT_OF_STOCK',
    );
    const ids = off ? [a.id, off.id] : [a.id];
    expect((await admin('put', `/products/${p.id}/knowledge`).send(CARD(ids))).status).toBe(200);
    expect((await inApp(p.id)).storyCard.goesWith.map((x) => x.id)).toEqual([a.id]);
  });
});
