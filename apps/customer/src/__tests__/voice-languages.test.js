/**
 * Voice, 11 Dec: what the owner hit, and the class of each.
 *
 *  - Telugu did nothing on an iPhone: Apple's recogniser has no Telugu, so the mic refused to start.
 *    Now a phone without the language listens in Indian English (listen.js).
 *  - "brinjal" said while listening in Hindi: an English name comes back in Hindi or Telugu letters
 *    ("ब्रिंजल", "జింజర్", "ओनियन"). Every product is found by its English, Hindi and Telugu names, in
 *    every script, and by its English name as an Indian script writes it.
 *  - "make it 1 kg" became one kilo more: English command words said in Hindi or Telugu come back
 *    in that script too ("मेक इट वन केजी"), and were not understood. And "add 2 more kg", "isko 2
 *    kilo kar do", "2 kilo aur badhao", "sirf ek kilo", "oka kilo chaalu" were misread.
 *
 * Run against the catalogue the app ships with in its mock (same names and units as live).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {},
  useSpeechRecognitionEvent: () => {},
}));

import { PRODUCTS } from '../api/mock/data';
import { buildProductIndex } from '../lib/voice/products';
import { parse } from '../lib/voice/parse';
import { createVoiceSession } from '../lib/voice/session';
import { toLatin } from '../lib/voice/translit';
import { learnLocales, markUnsupported, recogniserFor } from '../lib/voice/listen';

const index = buildProductIndex(PRODUCTS);
const byName = (n) => PRODUCTS.find((p) => p.name === n);

/** How each product is said, as the Hindi and Telugu recognisers write it, and in Latin. */
const SAID = {
  Spinach: ['स्पिनच', 'स्पिनैच', 'पालक', 'స్పినాచ్', 'పాలకూర', 'palak'],
  'Fenugreek leaves': ['मेथी', 'मेथी के पत्ते', 'మెంతి కూర'],
  Amaranth: ['चौलाई', 'తోటకూర'],
  Coriander: ['कोरिएंडर', 'धनिया', 'కొత్తిమీర', 'కోరియాండర్', 'dhaniya'],
  Mint: ['मिंट', 'पुदीना', 'మింట్', 'పుదీనా'],
  'Curry leaves': ['करी लीव्स', 'कढ़ी पत्ता', 'కరివేపాకు', 'కర్రీ లీవ్స్'],
  'Spring onion': ['स्प्रिंग अनियन', 'हरा प्याज़', 'స్ప్రింగ్ ఆనియన్', 'ఉల్లికాడలు'],
  Ginger: ['जिंजर', 'अदरक', 'జింజర్', 'అల్లం'],
  Garlic: ['गार्लिक', 'लहसुन', 'గార్లిక్', 'వెల్లుల్లి', 'ఎల్లిపాయ'],
  'Green chilli': [
    'ग्रीन चिली',
    'हरी मिर्च',
    'मिर्ची',
    'గ్రీన్ చిల్లీ',
    'పచ్చి మిర్చి',
    'మిరపకాయలు',
  ],
  Lemon: ['लेमन', 'नींबू', 'నిమ్మకాయలు', 'లెమన్'],
  Tomato: ['टोमैटो', 'टमाटर', 'टोमेटो', 'టమాటో', 'టమోటాలు', 'టొమాటో'],
  Onion: ['अनियन', 'ओनियन', 'प्याज', 'प्याज़', 'ఆనియన్', 'ఉల్లిపాయలు', 'ఉల్లి గడ్డ'],
  Potato: ['पोटैटो', 'आलू', 'పొటాటో', 'బంగాళాదుంపలు', 'ఆలుగడ్డ'],
  Brinjal: [
    'ब्रिंजल',
    'ब्रिंजाल',
    'बिंजल',
    'ब्रिंजल्स',
    'बैंगन',
    'बेंगन',
    'एगप्लांट',
    'బ్రింజల్',
    'వంకాయలు',
    'వంకాయ',
    'brinjal',
    'Brinjal',
  ],
  Okra: ['ओकरा', 'भिंडी', 'लेडीज़ फिंगर', 'లేడీస్ ఫింగర్', 'బెండకాయలు', 'ఓక్రా'],
  Carrot: ['कैरेट', 'कैरट', 'गाजर', 'క్యారెట్', 'క్యారట్లు', 'కేరట్'],
  Beetroot: ['बीटरूट', 'चुकंदर', 'బీట్ రూట్'],
  Cabbage: ['कैबेज', 'पत्ता गोभी', 'క్యాబేజీ', 'క్యాబేజ్'],
  Cauliflower: ['कॉलीफ्लावर', 'फूलगोभी', 'फूल गोभी', 'కాలీఫ్లవర్', 'గోబి పువ్వు'],
  Capsicum: ['कैप्सिकम', 'शिमला मिर्च', 'క్యాప్సికం', 'బెంగళూరు మిర్చి'],
  'Sweet corn': ['स्वीट कॉर्न', 'भुट्टा', 'స్వీట్ కార్న్', 'మొక్కజొన్న'],
  Radish: ['रेडिश', 'मूली', 'ముల్లంగి', 'రాడిష్'],
  Cucumber: ['कुकुम्बर', 'खीरा', 'కుకుంబర్', 'దోసకాయ'],
  Pumpkin: ['पंपकिन', 'कद्दू', 'గుమ్మడికాయ', 'పంప్కిన్'],
  Drumstick: ['ड्रमस्टिक', 'सहजन', 'మునగకాయ', 'మునక్కాయలు', 'డ్రమ్ స్టిక్'],
  'Bitter gourd': ['बिटर गॉर्ड', 'करेला', 'కాకరకాయ'],
  'Bottle gourd': ['बॉटल गॉर्ड', 'लौकी', 'घिया', 'సొరకాయ', 'ఆనపకాయ'],
  'Ridge gourd': ['रिज गॉर्ड', 'तोरई', 'तुरई', 'బీరకాయ'],
  'Ivy gourd': ['टिंडोरा', 'कुंदरू', 'దొండకాయ'],
  'Snake gourd': ['स्नेक गॉर्ड', 'चिचिंडा', 'పొట్లకాయ'],
  'French beans': ['फ्रेंच बीन्स', 'बीन्स', 'ఫ్రెంచ్ బీన్స్', 'బీన్స్'],
  Banana: ['बनाना', 'केला', 'केले', 'అరటిపండ్లు', 'అరటి పండు', 'బనానా'],
  Papaya: ['पपाया', 'पपीता', 'బొప్పాయి', 'పపాయ'],
  Guava: ['ग्वावा', 'अमरूद', 'జామకాయ', 'జామపండు'],
  Pomegranate: ['पोमेग्रेनेट', 'अनार', 'దానిమ్మ', 'దానిమ్మ పండు'],
  'Green grapes': ['ग्रीन ग्रेप्स', 'अंगूर', 'ద్రాక్ష', 'గ్రేప్స్'],
  'Soaked almonds': ['बादाम', 'బాదం', 'आलमंड'],
  Prawns: ['प्रॉन्स', 'झींगा', 'రొయ్యలు', 'ప్రాన్స్'],
  'Chicken curry cut': ['चिकन', 'చికెన్', 'కోడి మాంసం'],
  'Mutton curry cut': ['मटन', 'మటన్'],
  'Country eggs': ['अंडे', 'గుడ్లు', 'నాటు కోడి గుడ్లు', 'देसी अंडे'],
};

describe('every product, by any of its names, in any script', () => {
  const cases = Object.entries(SAID).flatMap(([name, xs]) =>
    xs.flatMap((x) => [
      [name, `2 किलो ${x} डालो`],
      [name, `${x} రెండు కిలోలు`],
      [name, `add 2 kg ${x}`],
    ]),
  );
  it.each(cases)('%s: "%s"', (name, sentence) => {
    const cart = parse(sentence, index).filter((i) => i.type === 'cart');
    expect(cart.map((i) => i.product?.name)).toEqual([name]);
  });

  it('every product in the catalogue is covered above', () => {
    const covered = new Set(Object.keys(SAID));
    const veg = PRODUCTS.filter((p) => p.isActive !== false && !covered.has(p.name)).map(
      (p) => p.name,
    );
    // These have Telugu-only or descriptive names that no one says in English.
    expect(veg.sort()).toEqual(
      [
        'Broad beans',
        'Cluster beans',
        'Ice apple',
        'Kala chana sprouts',
        'Moong sprouts',
        'Ponnaganti aaku',
        'Raw banana',
        'Raw jackfruit',
        'Soaked chana',
        'Sorrel leaves',
      ].sort(),
    );
  });
});

describe('English words said while listening in Hindi or Telugu', () => {
  const show = (it) =>
    it.type === 'cart'
      ? `${it.op} ${it.product ? it.product.name : 'it'}${it.amount ? ` ${it.amount.value}${it.amount.unit || ''}` : ''}`
      : it.type === 'command'
        ? `command:${it.command}`
        : it.type;
  it.each([
    ['मेक इट वन केजी', ['SET it 1KG']],
    ['మేక్ ఇట్ వన్ కేజీ', ['SET it 1KG']],
    ['मेक इट टू केजी', ['SET it 2KG']],
    ['चेंज इट टू थ्री केजी', ['SET it 3KG']],
    ['इसको वन केजी कर दो', ['SET it 1KG']],
    ['ऐड टू केजी टोमेटो', ['ADD Tomato 2KG']],
    ['ఆడ్ టూ కేజీ టమాటో', ['ADD Tomato 2KG']],
    ['इंक्रीज़ टोमेटो बाय वन केजी', ['MORE Tomato 1KG']],
    ['ఇంక్రీజ్ బై వన్ కేజీ', ['MORE it 1KG']],
    ['रिड्यूस इट बाय हाफ केजी', ['LESS it 0.5KG']],
    ['रिमूव ओनियन', ['REMOVE Onion']],
    ['రిమూవ్ ఆనియన్', ['REMOVE Onion']],
    ['वन मोर केजी', ['MORE it 1KG']],
    ['टू केजी मोर', ['MORE it 2KG']],
    ['डिक्रीज़ इट', ['LESS it']],
    ['రెండు డజన్ల అరటిపండ్లు', ['SET Banana 2DOZEN']],
  ])('"%s"', (sentence, want) => {
    expect(parse(sentence, index).map(show)).toEqual(want);
  });

  it('script spellings turn back into the English word', () => {
    expect(toLatin('मेक इट वन केजी')).toBe('make it one kejii');
    expect(toLatin('ఇంక్రీజ్ బై టూ')).toBe('increase by to');
    // Real Hindi and Telugu words are left alone.
    expect(toLatin('दो किलो टमाटर')).toBe('do kilo tamaatar');
    expect(toLatin('రెండు కిలోలు')).toBe('rendu kilolu');
  });
});

/** The basket after saying each sentence in turn, word by word as the phone sends it. */
function after(sentences, start = {}) {
  const basket = new Map(Object.entries(start).map(([n, q]) => [byName(n).id, q]));
  const clock = { t: 1_000_000 };
  const exec = {
    getQty: (id) => basket.get(id) || 0,
    setQty: (p, q) => (q > 0 ? basket.set(p.id, q) : basket.delete(p.id)),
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
  const s = createVoiceSession({
    index,
    exec,
    household: () => null,
    searchUnknown: false,
    now: () => clock.t,
  });
  for (const said of sentences) {
    clock.t += 5000;
    const words = said.split(' ');
    // A partial result per word, and a "final" at every pause (every third word), as iOS sends.
    for (let n = 1; n <= words.length; n++) {
      clock.t += 300;
      s.update(words.slice(0, n).join(' '), { final: n % 3 === 0 });
    }
    s.update(said, { final: true });
    clock.t += 1500;
    s.update(said, { final: true }); // and once more after a pause, as iOS does
    s.commit();
  }
  const out = {};
  for (const [id, q] of basket) out[PRODUCTS.find((p) => p.id === id).name] = q;
  return out;
}

describe('set a quantity, or change it by an amount', () => {
  // Tomato is sold by the kilo. Each starts from 1 kg of tomato in the basket.
  it.each([
    // set: the amount said is what it becomes
    ['make it to 1 kg', 1],
    ['make it 2 kg', 2],
    ['make it to 2 kgs', 2],
    ['make it 3 kilo', 3],
    ['make it one kg', 1],
    ['make it half kg', 0.5],
    ['make it 1.5 kg', 1.5],
    ['make it one and half kg', 1.5],
    ['set it to 2 kg', 2],
    ['change it to 2 kg', 2],
    ['make tomato 2 kg', 2],
    ['tomato make it 2 kg', 2],
    ['tomato 2 kg only', 2],
    ['only 2 kg tomato', 2],
    ['just 2 kg', 2],
    ['increase it to 3 kg', 3],
    ['reduce it to half kg', 0.5],
    // change: the amount said is added or taken off
    ['increase 2 kg', 3],
    ['increase by 2 kg', 3],
    ['increase it by 2 kgs', 3],
    ['increase more 2 kgs', 3],
    ['increase 2 kgs more', 3],
    ['increase tomato by 2 kg', 3],
    ['add 2 more kg', 3],
    ['add 2 kg more', 3],
    ['2 kg more', 3],
    ['2 more kg', 3],
    ['one more kg', 2],
    ['add one more kg', 2],
    ['add 1 more kg', 2],
    ['reduce 500 grams', 0.5],
    ['reduce it by half kg', 0.5],
    ['less 500 g', 0.5],
    ['remove 500 grams', 0.5],
    ['decrease 1 kg', 0],
    ['remove it', 0],
  ])('"%s" → %s kg', (said, kg) => {
    expect(after(['add tomato 1 kg', said]).Tomato || 0).toBe(kg);
  });

  it.each([
    // Hindi
    [['टमाटर एक किलो', 'टमाटर 2 किलो और बढ़ाओ'], 3],
    [['टमाटर एक किलो', 'दो किलो और'], 3],
    [['टमाटर एक किलो', 'और दो किलो'], 3],
    [['टमाटर एक किलो', 'दो किलो और डालो'], 3],
    [['टमाटर एक किलो', 'दो किलो बढ़ाओ'], 3],
    [['टमाटर एक किलो', 'इसे दो किलो कर दो'], 2],
    [['टमाटर एक किलो', 'दो किलो कर दो'], 2],
    [['टमाटर एक किलो', 'मेक इट टू केजी'], 2],
    [['टमाटर एक किलो', 'वन मोर केजी'], 2],
    [['टमाटर 3 किलो', 'एक किलो कम करो'], 2],
    [['टमाटर 3 किलो', 'सिर्फ एक किलो'], 1],
    [['टमाटर 3 किलो', 'एक किलो बस'], 1],
    [['tamatar ek kilo', 'do kilo aur'], 3],
    [['tamatar ek kilo', 'do kilo kar do'], 2],
    [['tamatar ek kilo', 'isko do kilo kar do'], 2],
    // Telugu
    [['టమాటా ఒక కిలో', 'ఇంకో రెండు కిలోలు'], 3],
    [['టమాటా ఒక కిలో', 'ఇంకా రెండు కిలోలు వేయి'], 3],
    [['టమాటా ఒక కిలో', 'రెండు కిలోలు పెంచు'], 3],
    [['టమాటా ఒక కిలో', 'రెండు కిలోలు చేయి'], 2],
    [['టమాటా ఒక కిలో', 'మేక్ ఇట్ టూ కేజీ'], 2],
    [['టమాటా మూడు కిలోలు', 'ఒక కిలో తగ్గించు'], 2],
    [['టమాటా మూడు కిలోలు', 'ఒక కిలో చాలు'], 1],
    [['tomato okka kilo', 'inko rendu kilolu'], 3],
    [['tomato okka kilo', 'rendu kilolu cheyyi'], 2],
    [['tomato moodu kilolu', 'oka kilo chaalu'], 1],
  ])('%j → %s kg', (sentences, kg) => {
    expect(after(sentences).Tomato || 0).toBe(kg);
  });

  it('a change goes to the product named, others stay', () => {
    expect(after(['add tomato 1 kg and onion 2 kg', 'make onion 1 kg'])).toEqual({
      Tomato: 1,
      Onion: 1,
    });
    expect(after(['add tomato 1 kg and onion 2 kg', 'increase tomato by 1 kg'])).toEqual({
      Tomato: 2,
      Onion: 2,
    });
  });

  it('"stop" and "bas" with no amount still end listening, not set anything', () => {
    expect(parse('bas', index)).toEqual([{ type: 'command', command: 'STOP' }]);
    expect(parse('chaalu', index)).toEqual([{ type: 'command', command: 'STOP' }]);
  });
});

describe('words that are not products stay what they are', () => {
  it.each([
    'open my orders',
    'checkout',
    'add to cart',
    'clear my basket',
    'go to cart',
    'show my wallet',
    'repeat last order',
    'मेरा ऑर्डर कहाँ है',
    'ऑर्डर्स खोलो',
    'నా ఆర్డర్ ఎక్కడ',
  ])('"%s"', (sentence) => {
    expect(parse(sentence, index).filter((i) => i.type === 'cart' && i.product)).toEqual([]);
  });
});

describe('listening on a phone without the language', () => {
  it('uses the language itself while the phone has it', () => {
    expect(recogniserFor('te')).toEqual({ locale: 'te-IN', instead: false, hints: [] });
    expect(recogniserFor('hi').locale).toBe('hi-IN');
    expect(recogniserFor('en').locale).toBe('en-IN');
  });

  it('an empty list from the phone (Android 12 and older) changes nothing', () => {
    learnLocales([]);
    expect(recogniserFor('te').locale).toBe('te-IN');
  });

  it('an iPhone (no Telugu in its list) listens to Telugu in Indian English, with Telugu hints', () => {
    learnLocales(['en-IN', 'en-US', 'hi-IN', 'hi-IN-translit']);
    const te = recogniserFor('te');
    expect(te.locale).toBe('en-IN');
    expect(te.instead).toBe(true);
    expect(te.hints).toEqual(expect.arrayContaining(['rendu', 'kilolu', 'kavali', 'vaddu']));
    // Hindi is on the iPhone: it stays Hindi.
    expect(recogniserFor('hi')).toEqual({ locale: 'hi-IN', instead: false, hints: [] });
  });

  it('a phone that refuses a language mid-way switches for the rest of the visit', () => {
    markUnsupported('hi');
    expect(recogniserFor('hi').locale).toBe('en-IN');
    expect(recogniserFor('hi').hints).toEqual(expect.arrayContaining(['do', 'kilo', 'daalo']));
    // English is never marked off.
    markUnsupported('en');
    expect(recogniserFor('en').locale).toBe('en-IN');
  });

  it('Telugu heard through Indian English is understood', () => {
    // What en-IN writes for Telugu speech, spelt the way the hints ask for.
    expect(after(['rendu kilolu tomato kavali']).Tomato).toBe(2);
    expect(after(['vankaya oka kilo', 'inko ara kilo']).Brinjal).toBe(1.5);
    expect(after(['ullipaya rendu kilolu', 'ullipaya vaddu']).Onion).toBeUndefined();
  });
});
