/**
 * Voice understanding, 10 Dec: the sentence from the owner's screenshot, the kinds of mistake it
 * showed (a sentence the phone sends twice counted twice), and the kinds of sentence that were
 * misread: corrections, "don't add", fractions, "family of four", Hindi and Telugu.
 */
import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '../api/mock/data';
import { buildProductIndex } from '../lib/voice/products';
import { parse } from '../lib/voice/parse';
import { createVoiceSession } from '../lib/voice/session';

const index = buildProductIndex(PRODUCTS);
const read = (s) =>
  parse(s, index).map((i) =>
    i.type === 'cart'
      ? [
          i.op,
          i.product?.name ?? 'it',
          i.amount ? `${i.amount.value}${i.amount.unit ?? ''}` : '',
          i.people ?? '',
        ]
          .filter((x) => x !== '')
          .join(' ')
      : `${i.type}:${i.command ?? i.screen ?? (i.words || []).join(' ')}`,
  );

describe('reads what was meant', () => {
  const cases = [
    // the owner's sentence
    [
      'Can you add on 1 KG tomato 3 KG onions for spinach and Brinjal I want tomatoes to be 2 kg',
      ['ADD Tomato 1KG', 'ADD Onion 3KG', 'ADD Spinach 4', 'ADD Brinjal', 'SET Tomato 2KG'],
    ],
    // corrections
    ['tomato 2 kilo, sorry 3 kilo', ['SET Tomato 3KG']],
    ['add tomato no wait onion', ['ADD Onion']],
    // "sorry" naming a product said earlier corrects that one; the one just before stays
    [
      'add 1 kg tomato 3 kg onions 4 spinach and brinjal sorry make tomato 2 kg',
      ['ADD Onion 3KG', 'ADD Spinach 4', 'ADD Brinjal', 'SET Tomato 2KG'],
    ],
    ['add tomato 1 kg and onion, sorry, tomato 2 kg', ['ADD Onion', 'ADD Tomato 2KG']],
    ['make tomato 2 kg', ['SET Tomato 2KG']],
    ['add five kilos of onions, no, four kilos', ['ADD Onion 4KG']],
    ['add tomato 2 kg actually make it 3', ['SET Tomato 3KG']],
    ['actually make that 3 kg', ['SET it 3KG']],
    ['do kilo tamatar nahi nahi teen kilo', ['SET Tomato 3KG']],
    ['rendu kilo tomato kaadu moodu kilo', ['SET Tomato 3KG']],
    // not adding
    ["don't add onion", []],
    ['add tomato and onion, actually dont add onion', ['ADD Tomato']],
    ['tamatar mat daalna', []],
    ['I want 2 kg of tomatoes but no onions', ['ADD Tomato 2KG', 'REMOVE Onion']],
    // amounts
    ['add 1/2 kg carrots', ['ADD Carrot 0.5KG']],
    ['add ½ kg carrots', ['ADD Carrot 0.5KG']],
    ['add a quarter kilo of green chillies', ['ADD Green chilli 0.25KG']],
    ['add point five kg onion', ['ADD Onion 0.5KG']],
    ['one point five kg potato', ['SET Potato 1.5KG']],
    [
      'I need two kilos of tomatoes and half a kilo of onions',
      ['ADD Tomato 2KG', 'ADD Onion 0.5KG'],
    ],
    // "more" wins over "add": the same 3 kg on top, and "add 2 more kg" (no product) now works too.
    ['add 3 more kgs of potatoes', ['MORE Potato 3KG']],
    ['I want onions for a family of four', ['ADD Onion 4']],
    ['clear my basket', ['command:CLEAR']],
    // Hindi and Telugu, Latin and native script
    ['aadha kilo bhindi daal do', ['ADD Okra 0.5KG']],
    ['aloo dedh kilo aur gobhi ek', ['SET Potato 1.5KG', 'SET Cauliflower 1']],
    ['chaar logon ke liye tamatar', ['SET Tomato 4']],
    ['dhaniya ki do gaddi', ['SET Coriander 2BUNCH']],
    ['आलू डेढ़ किलो और धनिया दो गड्डी', ['SET Potato 1.5KG', 'SET Coriander 2BUNCH']],
    ['प्याज़ हटा दो', ['REMOVE Onion']],
    ['ullipayalu oka kilo inka tomato ara kilo', ['SET Onion 1KG', 'SET Tomato 0.5KG']],
    ['kottimeera rendu kattalu', ['SET Coriander 2BUNCH']],
    ['naluguriki tomato', ['SET Tomato 4']],
    ['బంగాళాదుంప ఒక కిలో మరియు ఉల్లిపాయ అర కిలో', ['SET Potato 1KG', 'SET Onion 0.5KG']],
    ['టమాటా వద్దు', ['REMOVE Tomato']],
    // a pumpkin is still a pumpkin
    ['kaddu do kilo', ['SET Pumpkin 2KG']],
    ['tamatar aur kaddu', ['ENSURE Tomato', 'ENSURE Pumpkin']],
  ];
  it.each(cases)('%s', (said, want) => {
    expect(read(said)).toEqual(want);
  });
});

/** The phone's recogniser, as it behaves on an iPhone: partials, finals at pauses, resends. */
function play(events) {
  const basket = new Map();
  let t = 1_000_000;
  const exec = {
    getQty: (id) => basket.get(id) || 0,
    setQty: (p, q) => basket.set(p.id, q),
    basket: () => [],
  };
  const s = createVoiceSession({
    index,
    exec,
    household: { adults: 4, children: 0 },
    searchUnknown: false,
    now: () => t,
  });
  for (const [dt, text, kind] of events) {
    t += dt;
    if (kind === 'end') {
      s.update(text, { final: true });
      s.commit({ fresh: true });
    } else s.update(text, { final: kind === 'final', settled: kind === 'settled' });
  }
  const out = {};
  for (const [id, q] of basket) if (q) out[PRODUCTS.find((p) => p.id === id).name] = q;
  return out;
}
const grow = (words, from = 1) =>
  Array.from({ length: words.length - from + 1 }, (_, n) => words.slice(0, n + from).join(' '));

describe('the basket ends where the sentence says, however the phone sends it', () => {
  const A =
    'Can you add on 1 KG tomato 3 KG onions for spinach and Brinjal I want tomatoes to be 2 kg'.split(
      ' ',
    );
  const whole = A.join(' ');
  const head = A.slice(0, 10);
  const tail = A.slice(10);
  const want = { Tomato: 2, Onion: 3, Spinach: 4 };
  const streams = {
    'word by word': [...grow(A).map((x) => [200, x]), [800, whole, 'final']],
    'final at every pause, then longer': [
      ...grow(A).map((x, i) => [200, x, [7, 9, 13, 15].includes(i) ? 'final' : '']),
      [800, whole, 'final'],
    ],
    'starts over after a final': [
      ...grow(head).map((x) => [200, x]),
      [100, head.join(' '), 'final'],
      ...grow(tail).map((x) => [200, x]),
      [600, tail.join(' '), 'final'],
    ],
    'starts over, then sends the whole thing': [
      ...grow(head).map((x) => [200, x]),
      [100, head.join(' '), 'final'],
      ...grow(tail).map((x) => [200, x]),
      [600, whole, 'final'],
    ],
    'starts over, then sends the whole thing again word by word': [
      ...grow(head).map((x) => [200, x]),
      [100, head.join(' '), 'final'],
      ...grow(tail).map((x) => [200, x]),
      [300, tail.join(' '), 'final'],
      ...grow(A).map((x) => [80, x]),
      [300, whole, 'final'],
    ],
    '"for" rewritten to "4" late': [
      ...grow(A)
        .slice(0, 12)
        .map((x) => [200, x]),
      ...grow(
        A.map((w) => (w === 'for' ? '4' : w)),
        12,
      ).map((x) => [200, x]),
      [500, whole.replace(' for ', ' 4 '), 'final'],
    ],
    'the last sentence repeated 3 s later': [
      ...grow(A).map((x) => [200, x]),
      [500, whole, 'final'],
      [3000, whole, 'final'],
    ],
    'listening restarts mid-sentence': [
      ...grow(head).map((x) => [200, x]),
      [100, head.join(' '), 'end'],
      ...grow(tail).map((x) => [200, x]),
      [600, tail.join(' '), 'final'],
    ],
  };
  it.each(Object.keys(streams))('%s', (k) => {
    const got = play(streams[k]);
    expect(got).toMatchObject(want);
    expect(got.Brinjal).toBeGreaterThan(0);
    expect(got.Brinjal).toBeLessThanOrEqual(1);
  });

  it('"one kilo" rewritten to "1 KG" is the same sentence', () => {
    const words = 'Can you add on one kilo tomato three kilo onions'.split(' ');
    expect(
      play([
        ...grow(words).map((x) => [200, x]),
        [200, 'Can you add on 1 KG tomato 3 KG onions'],
        [300, 'Can you add on 1 KG tomato 3 KG onions', 'final'],
      ]),
    ).toEqual({ Tomato: 1, Onion: 3 });
  });

  it('typed letter by letter, a correction of an earlier item lands on that item', () => {
    const said = 'add 1 kg tomato 3 kg onions 4 spinach and brinjal sorry make tomato 2 kg';
    const keys = Array.from({ length: said.length }, (_, n) => [120, said.slice(0, n + 1)]);
    const got = play([...keys, [300, said, 'final']]);
    expect(got).toMatchObject({ Tomato: 2, Onion: 3, Spinach: 4 });
    expect(got.Brinjal).toBeGreaterThan(0);
  });

  it('a correction mid-sentence takes back what was added', () => {
    const said = 'add 5 kg onion sorry 4 kg';
    expect(play([...grow(said.split(' ')).map((x) => [200, x]), [500, said, 'final']])).toEqual({
      Onion: 4,
    });
  });

  it('the same sentence said again on purpose, a while later, still counts', () => {
    expect(
      play([
        [0, 'add 1 kg tomato', 'final'],
        [2000, 'add 1 kg onion', 'final'],
        [9000, 'add 1 kg tomato', 'final'],
      ]),
    ).toEqual({ Tomato: 2, Onion: 1 });
  });
});

describe('editing the text on screen', () => {
  function setup(start = {}) {
    const basket = new Map(Object.entries(start));
    const exec = {
      getQty: (id) => basket.get(id) || 0,
      setQty: (p, q) => (q > 0 ? basket.set(p.id, q) : basket.delete(p.id)),
      basket: () => [],
    };
    const s = createVoiceSession({ index, exec, searchUnknown: false, now: () => 0 });
    const names = () => {
      const out = {};
      for (const [id, q] of basket) out[PRODUCTS.find((p) => p.id === id)?.name ?? id] = q;
      return out;
    };
    return { s, names };
  }
  const tomato = PRODUCTS.find((p) => p.name === 'Tomato').id;

  it('replaces what the heard words did with what the edited words say', () => {
    const { s, names } = setup({ [tomato]: 1 });
    s.update('add 2 kg tomato and 3 kg onion', { final: true });
    expect(names()).toEqual({ Tomato: 3, Onion: 3 });
    const snap = s.revise('add 2 kg tomato and 1 kg potato');
    // The tomato already in the basket stays; the onion goes; the potato comes.
    expect(names()).toEqual({ Tomato: 3, Potato: 1 });
    expect(snap.effects.map((e) => e.product?.name)).toEqual(['Tomato', 'Potato']);
  });

  it('works after listening ended, and on a typed line', () => {
    const { s, names } = setup();
    s.update('3 kg onion', { final: true });
    s.commit({ fresh: true });
    s.revise('4 kg onion');
    expect(names()).toEqual({ Onion: 4 });
    s.update('1 kg tomato', { final: true });
    s.commit();
    s.revise('2 kg tomato');
    expect(names()).toEqual({ Onion: 4, Tomato: 2 });
  });

  it('only takes back the text on screen, not earlier ones', () => {
    const { s, names } = setup();
    s.update('1 kg tomato', { final: true });
    s.commit({ fresh: true });
    s.update('2 kg onion', { final: true });
    s.revise('');
    expect(names()).toEqual({ Tomato: 1 });
  });

  it('spans a sentence the phone split at a pause', () => {
    const { s, names } = setup();
    s.update('add 1 kg tomato', { final: true });
    s.update('2 kg onion', { final: true }); // a new sentence in the same run
    s.revise('add 1 kg potato');
    expect(names()).toEqual({ Potato: 1 });
  });
});
