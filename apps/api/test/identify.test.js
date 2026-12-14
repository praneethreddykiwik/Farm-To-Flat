import { describe, expect, it } from 'vitest';
import { catalogueForPrompt, parseReply, resolve, systemPrompt } from '../src/lib/identify.js';

const PRODUCTS = [
  { id: 'p_tomato', name: 'Tomato', aliases: ['tamata', 'టమాటా'] },
  { id: 'p_palak', name: 'Spinach', aliases: ['palakura', 'palak', 'పాలకూర'] },
  { id: 'p_thota', name: 'Amaranth', aliases: ['thotakura', 'chaulai'] },
];

describe('the prompt we pay for on every photograph', () => {
  it('lists every product as id + name + romanised aliases (script names cost tokens)', () => {
    const c = catalogueForPrompt(PRODUCTS);
    // Telugu script dropped on 21 Nov 2026 to save tokens on Groq's free plan.
    expect(c).toContain('p_tomato\tTomato (tamata)');
    expect(c).not.toContain('టమాటా');
    expect(c.split('\n')).toHaveLength(3);
  });

  it('a label the model gives in Telugu script still finds the product', () => {
    const r = resolve(PRODUCTS, { label: 'టమాటా', productId: null, confidence: 0.8 });
    expect(r.product?.id ?? r.productId).toBe('p_tomato');
  });

  it('tells the model never to invent an id', () => {
    expect(systemPrompt(PRODUCTS)).toContain('Never invent one');
  });
});

describe('parsing the model reply', () => {
  it('reads a well-formed answer', () => {
    expect(parseReply('{"label":"Tomato","productId":"p_tomato","confidence":0.9}')).toEqual({
      label: 'Tomato',
      productId: 'p_tomato',
      confidence: 0.9,
    });
  });

  it('never throws on malformed output', () => {
    for (const bad of ['', 'not json', '{', '[]', 'null'])
      expect(() => parseReply(bad)).not.toThrow();
    expect(parseReply('garbage').productId).toBeNull();
  });

  it('clamps a confidence outside 0..1 instead of trusting it', () => {
    expect(parseReply('{"confidence":5}').confidence).toBe(1);
    expect(parseReply('{"confidence":-2}').confidence).toBe(0);
    expect(parseReply('{"confidence":"high"}').confidence).toBe(0);
  });
});

describe('resolving against the real catalogue', () => {
  it('accepts an id that exists', () => {
    const r = resolve(PRODUCTS, { label: 'Tomato', productId: 'p_tomato', confidence: 0.9 });
    expect(r.product.id).toBe('p_tomato');
    expect(r.via).toBe('id');
  });

  it('REFUSES an invented id and falls back to searching the label', () => {
    const r = resolve(PRODUCTS, {
      label: 'tomato',
      productId: 'p_does_not_exist',
      confidence: 0.95,
    });
    expect(r.product.id).toBe('p_tomato');
    expect(r.via).toBe('search');
    // A search hit is a weaker claim than the model naming the id outright.
    expect(r.confidence).toBeLessThanOrEqual(0.6);
  });

  it('finds the product from a Telugu label', () => {
    expect(resolve(PRODUCTS, { label: 'టమాటా', productId: null, confidence: 0.8 }).product.id).toBe(
      'p_tomato',
    );
  });

  it('finds the product from a transliterated label', () => {
    expect(
      resolve(PRODUCTS, { label: 'palakura', productId: null, confidence: 0.8 }).product.id,
    ).toBe('p_palak');
  });

  it('returns nothing for produce we do not stock', () => {
    const r = resolve(PRODUCTS, { label: 'dragonfruit', productId: null, confidence: 0.9 });
    expect(r.product).toBeNull();
    expect(r.confidence).toBe(0);
    expect(r.via).toBe('none');
  });

  it('returns nothing when the photo is not produce at all', () => {
    expect(
      resolve(PRODUCTS, { label: 'a laptop', productId: null, confidence: 0 }).product,
    ).toBeNull();
  });

  it('does not offer the matched product as its own alternative', () => {
    const r = resolve(PRODUCTS, { label: 'tomato', productId: 'p_tomato', confidence: 0.9 });
    expect(r.alternatives.map((p) => p.id)).not.toContain('p_tomato');
  });
});

describe('several items in one photo', async () => {
  const { parseItems, relatedFor, resolveItems, MAX_ITEMS } = await import(
    '../src/lib/identify.js'
  );
  const { listProducts } = await import('../src/store.js');

  it('reads a list, the old one-item reply, and refuses junk without throwing', () => {
    expect(
      parseItems(
        '{"items":[{"label":"Tomato","productId":"p_tomato","related":["p_onion"],"confidence":0.9}]}',
      ),
    ).toEqual([{ label: 'Tomato', productId: 'p_tomato', related: ['p_onion'], confidence: 0.9 }]);
    expect(parseItems('{"label":"Okra","productId":"p_okra","confidence":2}')[0]).toMatchObject({
      productId: 'p_okra',
      confidence: 1,
      related: [],
    });
    expect(parseItems('not json')).toEqual([]);
    expect(parseItems('{"items":[]}')).toEqual([]);
    const many = JSON.stringify({
      items: Array.from({ length: 9 }, (_, i) => ({ label: `x${i}` })),
    });
    expect(parseItems(many)).toHaveLength(MAX_ITEMS);
  });

  it('related products: suggested ids first, never the item itself, never invented, at most 4', () => {
    const ps = listProducts();
    const tomato = ps.find((p) => p.id === 'p_tomato');
    const rel = relatedFor(ps, tomato, { ids: ['p_onion', 'p_tomato', 'p_made_up', 'p_onion'] });
    expect(rel[0].id).toBe('p_onion');
    expect(rel.map((p) => p.id)).not.toContain('p_tomato');
    expect(rel.map((p) => p.id)).not.toContain('p_made_up');
    expect(new Set(rel.map((p) => p.id)).size).toBe(rel.length);
    expect(rel.length).toBe(4); // filled from the same category
  });

  it("our model's own ranking comes before name and category, even across categories", () => {
    // 15 Dec 2026 (owner's papaya photo answered as potato): the row under the answer was the
    // model's own next guesses, cucumber and garlic, not a category fill (garlic is a herb).
    const ps = listProducts();
    const potato = ps.find((p) => p.id === 'p_potato');
    const rel = relatedFor(ps, potato, { ids: ['p_cucumber', 'p_garlic'], label: 'Potato' });
    expect(rel.slice(0, 2).map((p) => p.id)).toEqual(['p_cucumber', 'p_garlic']);
    const plain = relatedFor(ps, potato, { ids: [], label: 'Potato' });
    expect(plain.map((p) => p.id)).not.toContain('p_garlic');
  });

  it('the same thing listed twice is shown once; two different things keep their sections', () => {
    const ps = listProducts();
    const items = resolveItems(ps, [
      { label: 'tomato', productId: 'p_tomato', related: [], confidence: 0.9 },
      { label: 'Tomato ', productId: 'p_tomato', related: [], confidence: 0.8 },
    ]);
    expect(items).toHaveLength(1);
    const two = resolveItems(ps, [
      { label: 'yellow guava', productId: 'p_guava', related: [], confidence: 0.6 },
      { label: 'green guava', productId: 'p_guava', related: [], confidence: 0.6 },
    ]);
    expect(two.map((x) => x.label)).toEqual(['yellow guava', 'green guava']);
  });
});
