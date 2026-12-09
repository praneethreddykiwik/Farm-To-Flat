import { describe, expect, it } from 'vitest';
import { toLatin, soundKey } from '../lib/voice/translit';
import { buildProductIndex } from '../lib/voice/products';
import { actionable, parse as rawParse } from '../lib/voice/parse';
import { toProductQty, defaultQty, peopleQty } from '../lib/voice/quantity';

const parse = (s, i) => actionable(rawParse(s, i));

// The live catalogue's own shape (names and aliases as the admin console keeps them).
const P = (id, name, unit, increment, aliases, extra = {}) => ({
  id,
  name,
  unit,
  increment: String(increment),
  aliases,
  dailyCap: 100,
  ...extra,
});
const PRODUCTS = [
  P('tom', 'Tomato', 'KG', 0.25, ['tamata', 'tamatar', 'టమాటా'], { categoryId: 'cat_veg' }),
  P('oni', 'Onion', 'KG', 0.25, ['ullipaya', 'pyaz', 'ఉల్లిపాయ'], { categoryId: 'cat_veg' }),
  P('pot', 'Potato', 'KG', 0.25, ['bangaladumpa', 'aloo', 'బంగాళదుంప'], { categoryId: 'cat_veg' }),
  P('spi', 'Spinach', 'BUNCH', 1, ['palakura', 'palak', 'పాలకూర'], { categoryId: 'cat_leafy' }),
  P('cor', 'Coriander', 'BUNCH', 1, ['kothimeera', 'dhania', 'కొత్తిమీర'], {
    categoryId: 'cat_herb',
  }),
  P('chi', 'Green chilli', 'KG', 0.25, ['pachimirchi', 'hari mirch', 'పచ్చిమిర్చి']),
  P('lem', 'Lemon', 'PIECE', 1, ['nimmakaya', 'nimbu', 'నిమ్మకాయ']),
  P('ban', 'Banana', 'DOZEN', 1, ['arati pandu', 'kela', 'అరటిపండు'], { categoryId: 'cat_fruit' }),
  P('bri', 'Brinjal', 'KG', 0.25, ['vankaya', 'baingan', 'వంకాయ']),
  P('lad', "Lady's Finger", 'KG', 0.25, ['bendakaya', 'bhindi', 'బెండకాయ', 'ladies finger']),
  P('cab', 'Cabbage', 'PIECE', 1, ['cabbage', 'patta gobi', 'క్యాబేజీ']),
  P('pap', 'Papaya', 'PIECE', 1, ['boppayi', 'papita', 'బొప్పాయి']),
  P('cur', 'Curry leaves', 'BUNCH', 1, ['karivepaku', 'kadi patta', 'కరివేపాకు']),
  P('pea', 'Green Peas', 'KG', 0.25, ['పచ్చి బటాణి', 'हरी मटर']),
];
const index = buildProductIndex(PRODUCTS);
const run = (s) => parse(s, index);
const cart = (s) =>
  run(s)
    .filter((i) => i.type === 'cart')
    .map((i) => {
      const q = i.amount
        ? toProductQty(i.product, i.amount)
        : i.people
          ? peopleQty(i.product, i.people)
          : null;
      return `${i.op} ${i.product.id}${q != null ? ` ${q}` : ''}`;
    });

describe('script to Latin letters', () => {
  it('reads Hindi and Telugu produce words the way the catalogue spells them', () => {
    expect(toLatin('टमाटर')).toBe('tamaatar');
    expect(soundKey(toLatin('टमाटर'))).toBe(soundKey('tamatar'));
    expect(soundKey(toLatin('प्याज़'))).toBe(soundKey('pyaz'));
    expect(soundKey(toLatin('आलू'))).toBe(soundKey('aloo'));
    expect(toLatin('టమాటా')).toBe('tamaataa');
    expect(toLatin('అర కిలో')).toBe('ara kilo');
    expect(toLatin('किलो')).toBe('kilo');
    expect(toLatin('२ किलो')).toBe('2 kilo');
  });
});

describe('English', () => {
  it.each([
    ['add 1 kg tomato', ['ADD tom 1']],
    ['1 kg tomatoes and 2 bunches of spinach', ['SET tom 1', 'SET spi 2']],
    ['half kilo onion', ['SET oni 0.5']],
    ['250 grams green chilli', ['SET chi 0.25']],
    ['two fifty grams of ginger chilli', ['SET chi 0.25']],
    ['tomato 1 kg onion 2 kg', ['SET tom 1', 'SET oni 2']],
    ['1 kg tomato 2 kg onion', ['SET tom 1', 'SET oni 2']],
    ['remove tomato and onion', ['REMOVE tom', 'REMOVE oni']],
    ['more coriander', ['MORE cor']],
    ['less potato', ['LESS pot']],
    ['a dozen bananas', ['SET ban 1']],
    ['6 bananas', ['SET ban 1']],
    ['six lemons', ['SET lem 6']],
    ['make tomato 2 kg', ['SET tom 2']],
    ['add tomato to basket', ['ADD tom']],
    ['tomatoes for 4 people', ['SET tom 0.5']],
    ['i want okra and eggplant', ['ADD lad', 'ADD bri']],
    ['add green chillies', ['ADD chi']],
    ['one and a half kg potatoes', ['SET pot 1.5']],
  ])('%s', (said, want) => expect(cart(said)).toEqual(want));

  it('commands and screens', () => {
    expect(run('clear the basket')).toEqual([{ type: 'command', command: 'CLEAR' }]);
    expect(run('checkout')).toEqual([{ type: 'command', command: 'CHECKOUT' }]);
    expect(run('where is my order')).toEqual([{ type: 'command', command: 'TRACK' }]);
    expect(run('repeat my last order')).toEqual([{ type: 'command', command: 'REPEAT_LAST' }]);
    expect(run('open my orders')).toEqual([{ type: 'navigate', screen: 'orders' }]);
    expect(run('go to wallet')).toEqual([{ type: 'navigate', screen: 'wallet' }]);
    expect(run('switch to telugu')).toEqual([{ type: 'language', lang: 'te' }]);
    expect(run('undo')).toEqual([{ type: 'command', command: 'UNDO' }]);
    expect(run('show tomato')[0]).toMatchObject({ type: 'product', product: { id: 'tom' } });
    expect(run('search for mushrooms')).toEqual([{ type: 'search', query: 'mushrooms' }]);
  });
});

describe('Hindi', () => {
  it.each([
    ['एक किलो टमाटर', ['SET tom 1']],
    ['टमाटर आधा किलो और प्याज़ दो किलो', ['SET tom 0.5', 'SET oni 2']],
    ['आलू हटाओ', ['REMOVE pot']],
    ['टमाटर और प्याज़ हटाओ', ['REMOVE tom', 'REMOVE oni']],
    ['टमाटर एक किलो और प्याज़ हटाओ', ['SET tom 1', 'REMOVE oni']],
    ['थोड़ा और धनिया', ['MORE cor']],
    ['डेढ़ किलो आलू', ['SET pot 1.5']],
    ['ढाई सौ ग्राम हरी मिर्च', ['SET chi 0.25']],
    ['पाव किलो भिंडी', ['SET lad 0.25']],
    ['सवा किलो प्याज़', ['SET oni 1.25']],
    ['ek kilo tamatar aur do gaddi palak chahiye', ['SET tom 1', 'ADD spi 2']],
    ['tamatar do', ['ADD tom']],
    ['aloo kam karo', ['LESS pot']],
  ])('%s', (said, want) => expect(cart(said)).toEqual(want));

  it('commands', () => {
    expect(run('मेरा ऑर्डर कहाँ है')[0]).toEqual({ type: 'command', command: 'TRACK' });
    expect(run('sab hatao')).toEqual([{ type: 'command', command: 'CLEAR' }]);
    expect(run('order kar do')).toEqual([{ type: 'command', command: 'CHECKOUT' }]);
    expect(run('wallet kholo')).toEqual([{ type: 'navigate', screen: 'wallet' }]);
  });
});

describe('Hindi "aur": and, or more', () => {
  it.each([
    ['aur ek kilo tamatar', ['MORE tom 1']],
    ['ek kilo aur tamatar', ['MORE tom 1']],
    ['और एक किलो टमाटर', ['MORE tom 1']],
    ['tamatar ek kilo aur pyaz do kilo', ['SET tom 1', 'SET oni 2']],
    ['tamatar aur pyaz hatao', ['REMOVE tom', 'REMOVE oni']],
  ])('%s', (said, want) => expect(cart(said)).toEqual(want));
});

describe('Telugu', () => {
  it.each([
    ['ఒక కిలో టమాటా', ['SET tom 1']],
    ['అర కిలో ఉల్లిపాయ', ['SET oni 0.5']],
    ['ఉల్లిపాయ రెండు కిలోలు మరియు టమాటా వద్దు', ['SET oni 2', 'REMOVE tom']],
    ['పాలకూర రెండు కట్టలు', ['SET spi 2']],
    ['కొత్తిమీర ఇంకా', ['MORE cor']],
    ['బంగాళదుంప తగ్గించు', ['LESS pot']],
    ['వంకాయ తీసేయి', ['REMOVE bri']],
    ['rendu kilolu tamata kavali', ['ADD tom 2']],
    ['naluguriki tamata', ['SET tom 0.5']],
    // "inka" between two finished requests is "and"; anywhere else it is "more".
    ['ullipaya okka kilo inka tomato ara kilo', ['SET oni 1', 'SET tom 0.5']],
    ['ఉల్లిపాయ ఒక కిలో ఇంకా టమాటా అర కిలో', ['SET oni 1', 'SET tom 0.5']],
    ['tomato inka oka kilo', ['MORE tom 1']],
    ['inka oka kilo tomato', ['MORE tom 1']],
    ['inka tomato', ['MORE tom']],
    ['ullipaya okka kilo inka', ['MORE oni 1']],
  ])('%s', (said, want) => expect(cart(said)).toEqual(want));

  it('commands', () => {
    expect(run('anni teeseyi')).toEqual([{ type: 'command', command: 'CLEAR' }]);
    expect(run('order ekkada')).toEqual([{ type: 'command', command: 'TRACK' }]);
    expect(run('telugu lo')).toEqual([{ type: 'language', lang: 'te' }]);
  });
});

describe('quantities', () => {
  const tom = PRODUCTS[0];
  const spi = PRODUCTS[3];
  it('rounds to what can be bought and never passes the cap', () => {
    expect(toProductQty(tom, { value: 0.3, unit: 'KG' })).toBe(0.25);
    expect(toProductQty(tom, { value: 300, unit: 'KG' })).toBe(100);
    expect(toProductQty(tom, { value: 500, unit: null })).toBe(0.5);
    expect(toProductQty(spi, { value: 2, unit: null })).toBe(2);
  });
  it('with nothing said: one meal for the household when known, else half a kilo / one', () => {
    expect(defaultQty(tom, null)).toBe(0.5);
    expect(defaultQty(spi, null)).toBe(1);
    expect(defaultQty(tom, { adults: 4, children: 0 })).toBe(0.5);
  });
});
