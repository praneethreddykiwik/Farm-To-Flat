/**
 * Voice: the cases the owner hit on an iPhone on 10 Dec, and the class of each.
 *
 *  - quantities that jumped (10 kg of okra became 80): the recogniser marks a result final at every
 *    pause and then sends the same sentence again, longer;
 *  - "increase … by 10 kg", "reduce … to 2 kg", "plus", "minus", "make it", "double";
 *  - "at 2 kg of tomato" (the recogniser's spelling of "add");
 *  - family / just me switched mid-sentence;
 *  - a long session staying quick.
 * Run against the real catalogue the app ships with in its mock (same names and units as live).
 */
import { describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '../api/mock/data';
import { buildProductIndex } from '../lib/voice/products';
import { parse } from '../lib/voice/parse';
import { createVoiceSession, sameSentence } from '../lib/voice/session';

const index = buildProductIndex(PRODUCTS);
const byName = (n) => PRODUCTS.find((p) => p.name === n);
const ID = {
  tomato: byName('Tomato').id,
  onion: byName('Onion').id,
  okra: byName('Okra').id,
  brinjal: byName('Brinjal').id,
  ginger: byName('Ginger').id,
  garlic: byName('Garlic').id,
};

function setup(start = {}, household = null) {
  const basket = new Map(Object.entries(start));
  const writes = [];
  const clock = { t: 1_000_000 };
  const exec = {
    getQty: (id) => basket.get(id) || 0,
    setQty: (p, q) => {
      writes.push(`${p.id}=${q}`);
      if (q > 0) basket.set(p.id, q);
      else basket.delete(p.id);
    },
    basket: () =>
      [...basket].map(([id, qty]) => ({ product: PRODUCTS.find((p) => p.id === id), qty })),
    navigate: vi.fn(),
    openProduct: vi.fn(),
    search: vi.fn(),
    setLanguage: vi.fn(),
    repeatLast: vi.fn(),
    checkout: vi.fn(),
    track: vi.fn(),
    cancelOrder: vi.fn(),
    stop: vi.fn(),
  };
  const hh = { current: household };
  const s = createVoiceSession({
    index,
    exec,
    household: () => hh.current,
    searchUnknown: false,
    now: () => clock.t,
  });
  const q = (name) => basket.get(ID[name]) || 0;
  return { s, basket, writes, clock, hh, q };
}

describe('the iPhone sends the same sentence again after a pause', () => {
  it('does each request once, however many times the sentence comes back', () => {
    const { s, q, clock } = setup({ [ID.okra]: 2 });
    // What the phone sent for "increase lady's finger by 10 kgs … and add brinjal".
    s.update('increase ladies finger by');
    s.update('increase ladies finger by 10 kgs', { final: true }); // a pause: "final"
    clock.t += 400;
    s.update('increase ladies finger by 10 kgs and', {});
    s.update('increase ladies finger by 10 kgs and add brinjal', { final: true });
    clock.t += 300;
    s.update('increase ladies finger by 10 kgs and add brinjal', { final: true }); // again
    clock.t += 3000;
    s.update('increase ladies finger by 10 kgs and add brinjal', { final: true }); // and again
    expect(q('okra')).toBe(12);
    expect(q('brinjal')).toBeGreaterThan(0);
    expect(q('brinjal')).toBeLessThanOrEqual(1);
  });

  it('the owner’s sentence ends with what was said, not a multiple of it', () => {
    const { s, q, clock } = setup();
    const said =
      'At 2 KG of tomato add five kgs of ginger garlic at 10 kgs of Ladyfinger so is this all suitable';
    const words = said.split(' ');
    // Word by word, with a "final" at every few words, as iOS 18+ does.
    for (let n = 1; n <= words.length; n++) {
      clock.t += 250;
      s.update(words.slice(0, n).join(' '), { final: n % 4 === 0 });
    }
    s.update(said, { final: true });
    expect(q('tomato')).toBe(2);
    expect(q('ginger')).toBe(5);
    expect(q('garlic')).toBeLessThanOrEqual(0.5);
    expect(q('okra')).toBe(10);
  });

  it('the same request said again, on purpose, does count again', () => {
    const { s, q, clock } = setup();
    s.update('add one more tomato', { final: true });
    const first = q('tomato');
    clock.t += 4000;
    // Said again in the same breath: the phone sends it as the sentence going on.
    s.update('add one more tomato and add one more tomato', { final: true });
    expect(q('tomato')).toBeGreaterThan(first);
    // Said again after listening restarted (a new run of the recogniser): the panel commits.
    const second = q('tomato');
    s.commit();
    s.update('add one more tomato', { final: true });
    expect(q('tomato')).toBeGreaterThan(second);
  });

  it('a slightly different sentence a while after a final is a new request', () => {
    const { s, q, clock } = setup();
    s.update('add 1 kg tomato', { final: true });
    clock.t += 4000;
    s.update('add 2 kg tomato', { final: true });
    expect(q('tomato')).toBe(3);
  });

  it('a different sentence after a final starts afresh, and the first stays done', () => {
    const { s, q, clock } = setup();
    s.update('2 kg onion', { final: true });
    clock.t += 200;
    s.update('1 kg tomato', { final: true });
    expect(q('onion')).toBe(2);
    expect(q('tomato')).toBe(1);
  });
});

describe('a finished sentence sent again ahead of the next one', () => {
  it('only the new words are done (a text field that was not cleared, a recogniser that went on)', () => {
    const { s, q } = setup();
    const lines = [
      'At 2 KG of tomato add five kgs of ginger garlic at 10 kgs of Ladyfinger',
      'increase lady’s finger by 10 kgs',
      'decrease tomato to 1 kg',
      'can you add brinjal',
    ];
    // What the iPhone sent when lines were typed fast: each one glued to the end of the last.
    let field = '';
    for (const line of lines) {
      for (const ch of line) {
        field += ch;
        s.update(field);
      }
      s.update(field, { final: true });
      s.commit();
    }
    expect(q('tomato')).toBe(1);
    expect(q('ginger')).toBe(5);
    expect(q('okra')).toBe(20);
    expect(q('brinjal')).toBeGreaterThan(0);
    expect(q('brinjal')).toBeLessThanOrEqual(1);
  });

  it('after the recogniser starts a new run, the same words count again', () => {
    const { s, q } = setup();
    s.update('add 1 kg tomato and', { final: true });
    s.commit({ fresh: true });
    s.update('add 1 kg tomato and onion', { final: true });
    expect(q('tomato')).toBe(2);
  });
});

describe('changing what is already in the basket', () => {
  const cases = [
    // [start kg, sentence, end kg]
    [5, 'increase tomato by 2 kg', 7],
    [5, 'increase tomato by 2 kgs', 7],
    [5, 'add 2 more kg of tomato', 7],
    [5, 'add another kg of tomato', 6],
    [5, 'one more kg of tomato', 6],
    [5, 'tomato plus 2 kg', 7],
    [5, 'tomato minus 1 kg', 4],
    [5, 'reduce tomato by 1 kg', 4],
    [5, 'decrease tomato to 2 kg', 2],
    [5, 'reduce tomato to 2 kg', 2],
    [5, 'increase tomato to 8 kg', 8],
    [5, 'increase tomato quantity to 8 kg', 8],
    [5, 'make tomato 3 kg', 3],
    [5, 'change tomato to 3 kg', 3],
    [5, 'tomato should be 3 kg', 3],
    [5, 'set tomato to half kilo', 0.5],
    [5, 'remove 1 kg tomato', 4],
    [5, 'remove tomato', 0],
    [5, 'double the tomato', 10],
    [5, 'tamatar 2 kilo badhao', 7],
    [5, 'tamatar ek kilo kam karo', 4],
  ];
  it.each(cases)('%s kg, "%s" → %s kg', (start, said, end) => {
    const { s, q } = setup({ [ID.tomato]: start });
    s.update(said, { final: true });
    expect(q('tomato')).toBe(end);
  });

  it('"it" is the product last spoken about', () => {
    const { s, q, clock } = setup();
    s.update('add 1 kg tomato', { final: true });
    clock.t += 3000;
    s.update('make it 3 kg', { final: true });
    expect(q('tomato')).toBe(3);
    clock.t += 3000;
    s.update('increase it by 1 kg', { final: true });
    expect(q('tomato')).toBe(4);
    clock.t += 3000;
    s.update('reduce that to 2 kg', { final: true });
    expect(q('tomato')).toBe(2);
  });

  it('"set onion to half kilo" is half a kilo, not two and a half', () => {
    const intents = parse('set onion to half kilo', index);
    expect(intents[0]).toMatchObject({ op: 'SET', amount: { value: 0.5, unit: 'KG' } });
  });

  it('"at" heard for "add" is add, never the Hindi eight', () => {
    expect(parse('At 2 KG of tomato', index)[0]).toMatchObject({
      op: 'ADD',
      amount: { value: 2, unit: 'KG' },
    });
    expect(parse('at 10 kgs of Ladyfinger', index)[0]).toMatchObject({
      op: 'ADD',
      amount: { value: 10, unit: 'KG' },
    });
  });

  it('"can you add brinjal" adds brinjal', () => {
    const { s, q } = setup();
    s.update('can you add brinjal', { final: true });
    expect(q('brinjal')).toBeGreaterThan(0);
  });
});

describe('family or just me', () => {
  it('no amount: one meal for the family, a single serving for just me', () => {
    const fam = setup({}, { adults: 4, children: 0 });
    fam.s.update('add tomato', { final: true });
    expect(fam.q('tomato')).toBe(0.5); // 4 × 125 g
    const me = setup({}, { adults: 1, children: 0 });
    me.s.update('add tomato', { final: true });
    expect(me.q('tomato')).toBe(0.25);
  });

  it('herbs and aromatics are one step whatever the family size', () => {
    const fam = setup({}, { adults: 6, children: 2 });
    fam.s.update('add ginger and garlic', { final: true });
    expect(fam.q('ginger')).toBe(0.25);
    expect(fam.q('garlic')).toBe(0.25);
  });

  it('switching family / just me mid-sentence does not do the sentence again', () => {
    const { s, q, hh } = setup({}, { adults: 4, children: 0 });
    s.update('2 kg onion and');
    hh.current = { adults: 1, children: 0 };
    s.update('2 kg onion and add tomato', { final: true });
    expect(q('onion')).toBe(2);
    expect(q('tomato')).toBe(0.25);
  });
});

describe('a long session stays quick', () => {
  it('a minute of talking, partial by partial, keeps up and writes each change once', () => {
    const { s, writes, clock } = setup();
    const sentence = (
      'add 2 kg tomato and 1 kg onion and add brinjal and increase tomato by 1 kg and ' +
      'add half kilo carrot and reduce onion by quarter kilo and add 2 bunches spinach and '
    ).repeat(4);
    const words = sentence.split(' ').filter(Boolean);
    const times = [];
    for (let n = 1; n <= words.length; n++) {
      clock.t += 200;
      // Several partials per word, as the recogniser sends.
      for (let r = 0; r < 3; r++) {
        const t0 = performance.now();
        s.update(words.slice(0, n).join(' '), { final: n % 9 === 0 });
        times.push(performance.now() - t0);
      }
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    // ~550 transcripts of up to 120 words. Before the caching this was ~22–89 ms each on a laptop
    // (and the phone froze); now ~3–5 ms. The bound is loose because CI machines are slower and run
    // many files at once (they measured ~10 ms): it is there to catch the old slowness coming back.
    expect(median).toBeLessThan(25);
    // Each request applied once, not once per partial: 28 requests, a correction now and then.
    expect(writes.length).toBeLessThan(28 * 3);
  });

  it('tells one sentence from the next', () => {
    const w = (x) => x.split(' ');
    expect(sameSentence(w('add tomato'), w('add tomato and onion'))).toBe(true);
    expect(sameSentence(w('add tomato 2 kg'), w('add tamato 2 kg'))).toBe(true);
    expect(sameSentence(w('add tomato'), w('remove onion'))).toBe(false);
    expect(sameSentence(w('add tomato and onion and carrot'), w('add'))).toBe(false);
  });
});
