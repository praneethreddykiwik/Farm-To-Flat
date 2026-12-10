/**
 * What was said → what to do.
 *
 * Fooducia's own voice understanding: no outside service, no model download, runs on the phone in a
 * few milliseconds. It reads a transcript in English, Hindi or Telugu (or a mix), finds the
 * requests in it, and returns one intent per request:
 *
 *   "1 kg tomato and 2 bunches of palak"        → add Tomato 1 kg, add Spinach 2
 *   "टमाटर आधा किलो और प्याज़ हटाओ"                → Tomato 0.5 kg, remove Onion
 *   "ఉల్లిపాయ రెండు కిలోలు, టమాటా వద్దు"            → Onion 2 kg, remove Tomato
 *   "more coriander", "thoda kam aloo"          → one step up / down
 *   "tomatoes for 4 people"                     → one meal for four
 *   "open my orders", "where is my order", "checkout", "repeat last order", "Telugu lo"
 *
 * How it works:
 *   1. The transcript becomes Latin letters (translit.js), so all three languages use one word list.
 *   2. Each word or phrase is tagged: a number, a unit, a verb, a command, a screen, a product…
 *      Phrases are compared by sound, so spelling and recogniser slips still match.
 *   3. Numbers, fractions and units are joined into amounts ("dhai sau gram" = 250 g).
 *   4. The words are cut into requests at "and" / "aur" / "mariyu", and where a second product
 *      starts. A request with no verb borrows the one before it ("remove tomato and onion") or, if
 *      it is a bare name, the one after it ("tamatar aur pyaz hatao").
 *   5. Each request becomes an intent.
 *
 * Pure. Quantities are worked out later, against the product (quantity.js).
 */
import {
  AMBIGUOUS_NUMBERS,
  COMMANDS,
  CORRECTIONS,
  FILLERS,
  FRACTIONS,
  HUNDREDS,
  JOINERS,
  LANGUAGE_CUES,
  LANGUAGES,
  NUMBERS,
  OPEN_WORDS,
  PEOPLE,
  PEOPLE_WORDS,
  PLUS_QUARTER,
  SCREENS,
  SEARCH_WORDS,
  UNITS,
  VERBS,
} from './lexicon';
import { productAt } from './products';
import { likeness, soundKey, toLatin } from './translit';

// ---------------------------------------------------------------- the phrase table

/** @typedef {{ words: string[], keys: string[], type: string, value: any }} Phrase */

/** @type {Phrase[] | null} */
let PHRASES = null;

function phraseTable() {
  if (PHRASES) return PHRASES;
  /** @type {Phrase[]} */
  const list = [];
  const add = (text, type, value) => {
    const words = toLatin(text).split(' ').filter(Boolean);
    if (words.length) list.push({ words, keys: words.map(soundKey), type, value });
  };
  for (const [cmd, xs] of Object.entries(COMMANDS)) xs.forEach((x) => add(x, 'COMMAND', cmd));
  for (const [verb, xs] of Object.entries(VERBS)) xs.forEach((x) => add(x, 'VERB', verb));
  for (const [unit, xs] of Object.entries(UNITS)) xs.forEach((x) => add(x, 'UNIT', unit));
  for (const [screen, xs] of Object.entries(SCREENS)) xs.forEach((x) => add(x, 'SCREEN', screen));
  for (const [lang, xs] of Object.entries(LANGUAGES)) xs.forEach((x) => add(x, 'LANG', lang));
  for (const [x, v] of Object.entries(FRACTIONS)) add(x, 'FRACTION', v);
  for (const [x, v] of Object.entries(PEOPLE_WORDS)) add(x, 'PEOPLE_N', v);
  PEOPLE.forEach((x) => add(x, 'PEOPLE', true));
  JOINERS.forEach((x) => add(x, 'JOIN', true));
  OPEN_WORDS.forEach((x) => add(x, 'OPEN', true));
  SEARCH_WORDS.forEach((x) => add(x, 'SEARCH', true));
  LANGUAGE_CUES.forEach((x) => add(x, 'LANGCUE', true));
  PLUS_QUARTER.forEach((x) => add(x, 'SAWA', true));
  CORRECTIONS.forEach((x) => add(x, 'CORRECT', true));
  // Longest first, so "take out" beats "take" and "one and a half" beats "one".
  list.sort((a, b) => b.words.length - a.words.length);
  PHRASES = list;
  return list;
}

/** Two words are the same word when they sound the same, allowing a slip in long ones. */
function sameWord(heardKey, key) {
  if (heardKey === key) return true;
  // "ordar"/"order", "kilolu"/"kilulu": one letter off in a word of five or more.
  return key.length >= 5 && likeness(heardKey, key) >= 0.75;
}

/** Longest phrase in the table, in words. */
const MAX_PHRASE = () => phraseTable()[0]?.words.length || 1;
/** Same idea as the product cache: each window of heard sounds is looked up once. */
const PHRASES_SEEN = new Map();

/** The phrases (all of them that fit, longest first) starting at `i`. */
function phrasesAt(words, keys, i) {
  const window = keys.slice(i, i + MAX_PHRASE()).join(' ');
  const hit = PHRASES_SEEN.get(window);
  if (hit) return hit;
  const found = findPhrasesAt(words, keys, i);
  if (PHRASES_SEEN.size > 5000) PHRASES_SEEN.clear();
  PHRASES_SEEN.set(window, found);
  return found;
}

function findPhrasesAt(words, keys, i) {
  const out = [];
  for (const p of phraseTable()) {
    if (i + p.words.length > words.length) continue;
    let ok = true;
    let score = 0;
    for (let k = 0; k < p.words.length && ok; k++) {
      ok = sameWord(keys[i + k], p.keys[k]);
      score += likeness(keys[i + k], p.keys[k]);
    }
    if (ok) out.push({ ...p, score: score / p.words.length });
  }
  // Longest first, then the closest: "kattalu" is the unit, not the verb "kavalu" one letter away.
  return out.sort((a, b) => b.words.length - a.words.length || b.score - a.score);
}

// ---------------------------------------------------------------- tagging

/**
 * @typedef {{ t: string, v?: any, words: string[], product?: any, hundred?: boolean }} Tag
 *   t: NUM AMB COMMAND VERB UNIT SCREEN LANG FRACTION PEOPLE PEOPLE_N JOIN OPEN SEARCH LANGCUE SAWA
 *      PRODUCT WORD
 */

/** @returns {Tag[]} */
export function tag(transcript, index) {
  const latin = pointNumbers(
    toLatin(fractionsAsDecimals(transcript))
      .replace(/(\d)([a-z])/g, '$1 $2') // "2kg" → "2 kg"
      .replace(/([a-z])(\d)/g, '$1 $2'),
  );
  const words = latin.split(' ').filter(Boolean);
  const keys = words.map(soundKey);
  /** @type {Tag[]} */
  const tags = [];
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const phrases = phrasesAt(words, keys, i);
    const long = phrases.find((p) => p.words.length >= 2);
    const prod = index ? productAt(index, words, i) : null;
    // A multi-word product name beats a phrase no longer than it ("green chilli", "arati pandu") —
    // unless it only sounds like one and starts on a word we know exactly: "kg karela" is a unit and
    // bitter gourd, not "kaccha kela"; "2 kg banana" is not "raw banana".
    const startsOnKnownWord =
      prod && prod.score < 1 && phrases.some((p) => p.words.length === 1 && p.keys[0] === keys[i]);
    if (prod && prod.len >= 2 && !startsOnKnownWord && (!long || prod.len >= long.words.length)) {
      tags.push({ t: 'PRODUCT', product: prod.product, words: words.slice(i, i + prod.len) });
      i += prod.len;
      continue;
    }
    if (long) {
      tags.push({ t: long.type, v: long.value, words: words.slice(i, i + long.words.length) });
      i += long.words.length;
      continue;
    }
    // The recogniser often writes "add" as "at" or "ad" ("at 2 kg of tomato"). Decided below,
    // once the next word is known; it is never the Hindi "aath" (eight), which sounds alike.
    if (AT_WORDS.has(w)) {
      tags.push({ t: 'AT', words: [w] });
      i += 1;
      continue;
    }
    if (/^\d+(\.\d+)?$/.test(w)) {
      tags.push({ t: 'NUM', v: Number(w), words: [w] });
      i += 1;
      continue;
    }
    if (AMBIGUOUS_NUMBERS.has(w)) {
      tags.push({ t: 'AMB', v: NUMBERS[w], words: [w] });
      i += 1;
      continue;
    }
    const numKey = Object.keys(NUMBERS).find(
      (n) => soundKey(n) === keys[i] && !AMBIGUOUS_NUMBERS.has(n),
    );
    if (numKey != null && !(prod && prod.score === 1)) {
      tags.push({ t: 'NUM', v: NUMBERS[numKey], words: [w], hundred: HUNDREDS.has(numKey) });
      i += 1;
      continue;
    }
    const single = phrases[0];
    // An exact product name beats a one-word phrase; a fuzzy one does not ("pay" is not papaya)
    // unless the phrase is only near too and the name is nearer ("praans" is prawns, not grams).
    if (prod && (prod.score === 1 || !single || (single.score < 1 && prod.score > single.score))) {
      tags.push({ t: 'PRODUCT', product: prod.product, words: words.slice(i, i + prod.len) });
      i += prod.len;
      continue;
    }
    if (single) {
      tags.push({ t: single.type, v: single.value, words: [w] });
      i += 1;
      continue;
    }
    if (!FILLERS.has(w)) tags.push({ t: 'WORD', words: [w] });
    i += 1;
  }
  // "at"/"ad": "add" when an amount or a product follows, else nothing.
  for (let k = 0; k < tags.length; k++) {
    if (tags[k].t !== 'AT') continue;
    const next = tags[k + 1]?.t;
    tags[k] = ['NUM', 'AMB', 'UNIT', 'FRACTION', 'PRODUCT', 'SAWA'].includes(next)
      ? { t: 'VERB', v: 'ADD', words: tags[k].words }
      : { t: 'FILLER', words: tags[k].words };
  }
  // Ambiguous number words: a number before an amount word or a product, else what they also mean.
  for (let k = 0; k < tags.length; k++) {
    if (tags[k].t !== 'AMB') continue;
    const next = tags[k + 1]?.t;
    const w = tags[k].words[0];
    const isTo = TO_WORDS.has(w);
    // "a quarter kilo", "half a kilo": the article, not one. "for a family": not four.
    if (
      ARTICLES.has(w) &&
      (next === 'FRACTION' || tags[k - 1]?.t === 'FRACTION' || next === 'PEOPLE')
    ) {
      tags[k] = { t: 'FILLER', words: tags[k].words };
      continue;
    }
    if (
      ['UNIT', 'PRODUCT'].includes(next) ||
      (next === 'PEOPLE' && !PREPOSITIONS.has(w)) ||
      // "to half kilo" is "to ½ kg", not 2½; "a half" and "one and a half" are numbers.
      (next === 'FRACTION' && !isTo) ||
      (next === 'NUM' && tags[k + 1].hundred && !isTo)
    ) {
      tags[k] = { t: 'NUM', v: tags[k].v, words: tags[k].words };
    } else if (isTo) {
      // "decrease tomato to 2 kg": the amount is where it should end up, not how much to change.
      tags[k] = { t: 'TO', words: tags[k].words };
    } else if (w === 'do' && k > 0) {
      tags[k] = { t: 'VERB', v: 'ADD', words: tags[k].words }; // Hindi "tamatar do" = give tomatoes
    } else {
      tags[k] = { t: 'FILLER', words: tags[k].words };
    }
  }
  const kept = tags.filter((x) => x.t !== 'FILLER');
  for (let k = 0; k < kept.length; k++) {
    const x = kept[k];
    const next = kept[k + 1]?.t;
    const numberNext = ['NUM', 'AMB', 'FRACTION', 'SAWA', 'UNIT'].includes(next);
    // Telugu "kaadu" (not) sounds like Hindi "kaddu" (pumpkin): right after a product and before a
    // number it is "not": "rendu kilo tomato kaadu moodu kilo".
    if (
      x.t === 'PRODUCT' &&
      x.words.length === 1 &&
      CORRECTION_KEYS.has(soundKey(x.words[0])) &&
      kept[k - 1]?.t === 'PRODUCT' &&
      numberNext
    )
      kept[k] = { t: 'CORRECT', words: x.words };
    // "five kilos of onions, no, four kilos", "do kilo nahi teen kilo": "no" before a number
    // corrects the amount; it does not remove anything.
    if (
      ((x.t === 'VERB' && x.v === 'REMOVE') || x.t === 'WORD') &&
      x.words.length === 1 &&
      NO_WORDS.has(x.words[0]) &&
      numberNext &&
      kept.slice(0, k).some((y) => y.t === 'PRODUCT')
    )
      kept[k] = { t: 'CORRECT', words: x.words };
    // "3 more kg of potatoes": the same as "3 kg more".
    if (
      x.t === 'NUM' &&
      kept[k + 1]?.t === 'VERB' &&
      kept[k + 1].v === 'MORE' &&
      kept[k + 2]?.t === 'UNIT'
    ) {
      kept[k] = kept[k + 1];
      kept[k + 1] = x;
    }
  }
  return kept;
}

const NO_WORDS = new Set(['no', 'nahi', 'nahin', 'nai', 'nako']);
let CORRECTION_KEYS_CACHE = null;
const CORRECTION_KEYS = {
  has: (k) =>
    (CORRECTION_KEYS_CACHE ||= new Set(
      CORRECTIONS.filter((w) => !w.includes(' ')).map((w) => soundKey(w)),
    )).has(k),
};

// ---------------------------------------------------------------- amounts

/**
 * Joins NUM / FRACTION / SAWA / UNIT runs into AMOUNT tags, and "4 people" into PEOPLE_N.
 * @param {Tag[]} tags
 */
export function joinAmounts(tags) {
  /** @type {any[]} */
  const out = [];
  let k = 0;
  while (k < tags.length) {
    const x = tags[k];
    // "a family of four", "members 3": the count after the people word.
    if (x.t === 'PEOPLE' && tags[k + 1]?.t === 'NUM' && tags[k + 2]?.t !== 'UNIT') {
      out.push({ t: 'PEOPLE_N', v: tags[k + 1].v, words: [...x.words, ...tags[k + 1].words] });
      k += 2;
      continue;
    }
    if (!['NUM', 'FRACTION', 'SAWA', 'UNIT'].includes(x.t)) {
      out.push(x);
      k += 1;
      continue;
    }
    let value = null;
    let plusQuarter = false;
    let unit = null;
    const words = [];
    while (k < tags.length && ['NUM', 'FRACTION', 'SAWA'].includes(tags[k].t)) {
      const y = tags[k];
      words.push(...y.words);
      if (y.t === 'SAWA') plusQuarter = true;
      else if (y.t === 'FRACTION')
        value = value == null ? y.v : value + y.v; // "ek aadha"? rare
      else if (y.hundred) value = (value == null ? 1 : value) * 100;
      else if (value == null) value = y.v;
      // "two fifty" = 250; "twenty five" = 25; "five hundred fifty" = 550.
      else if (value < 10 && y.v >= 10 && y.v < 100) value = (value ?? 0) * 100 + y.v;
      else if (value >= 20 && value % 10 === 0 && value < 100 && y.v < 10) value += y.v;
      else if (value >= 100 && y.v < 100) value += y.v;
      else break;
      k += 1;
    }
    if (k < tags.length && tags[k].t === 'UNIT') {
      unit = tags[k].v;
      words.push(...tags[k].words);
      k += 1;
    }
    if (value == null) value = 1; // "kilo tomato", "sawa kilo"
    if (plusQuarter) value += 0.25;
    // "4 people", "chaar log"
    if (!unit && tags[k]?.t === 'PEOPLE') {
      words.push(...tags[k].words);
      out.push({ t: 'PEOPLE_N', v: value, words });
      k += 1;
      continue;
    }
    out.push({ t: 'AMOUNT', v: { value, unit }, words });
  }
  return out.filter((x) => x.t !== 'PEOPLE');
}

// ---------------------------------------------------------------- requests

/**
 * One request. type: cart (op ADD | REMOVE | MORE | LESS | SET | ENSURE, product, amount, people),
 * command (command), navigate (screen), product (product), language (lang), search (query),
 * unknown (words), pending (a request still being said).
 * @typedef {{ type: string, [key: string]: any }} Intent
 */

const AT_WORDS = new Set(['at', 'ad']);
const TO_WORDS = new Set(['to', 'too']);
const ARTICLES = new Set(['a', 'an']);
/** Ambiguous words that are prepositions before "people": "for 4 people" has its number after. */
const PREPOSITIONS = new Set(['a', 'an', 'to', 'too', 'for']);

/** "1/2 kg", "½ kg", "1 ½ kg" → decimals, before the slash is lost with the other punctuation. */
export function fractionsAsDecimals(text) {
  return String(text || '')
    .replace(/(\d+)\s*([½¼¾])/g, (_m, a, f) => String(Number(a) + VULGAR[f]))
    .replace(/[½¼¾]/g, (f) => ` ${VULGAR[f]} `)
    .replace(/(\d+)\s*\/\s*(\d+)/g, (m, a, b) =>
      Number(b) > 0 ? String(Math.round((Number(a) / Number(b)) * 1000) / 1000) : m,
    );
}
const VULGAR = { '½': 0.5, '¼': 0.25, '¾': 0.75 };

const DIGIT_WORDS = {
  zero: 0,
  oh: 0,
  nought: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};
/** "point five kg", "one point five kilo", "1 point 5" → 0.5, 1.5. */
export function pointNumbers(latin) {
  const d = (w) => (w in DIGIT_WORDS ? String(DIGIT_WORDS[w]) : /^\d+$/.test(w) ? w : null);
  const words = latin.split(' ');
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const after = d(words[i + 1] || '');
    if (words[i] === 'point' && after != null) {
      const before = out.length ? d(out[out.length - 1]) : null;
      if (before != null) out.pop();
      out.push(`${before ?? 0}.${after}`);
      i += 1;
    } else out.push(words[i]);
  }
  return out.join(' ');
}
/** "make IT 2 kg", "increase THAT by 1 kg": the product last spoken about. */
const REF_WORDS = [
  'it',
  'that',
  'this',
  'them',
  'same',
  'those',
  // Hindi: "isko 2 kilo kar do", "ise badhao", "usse kam karo". Hindi script leaves the vowel in
  // the middle ("इसको" is "isako"), so both spellings.
  'isko',
  'isako',
  'usko',
  'usako',
  'ise',
  'isse',
  'use',
  'usse',
  'iska',
  'isaka',
  'uska',
  'usaka',
  // Telugu: "adi rendu kilolu cheyyi", "danni penchu".
  'adi',
  'idi',
  'danni',
  'daanini',
  'deenni',
  'deenini',
  'vaatini',
];
/** @type {Set<string> | null} */
let REF_KEYS = null;
const isRef = (w) => (REF_KEYS ||= new Set(REF_WORDS.map(soundKey))).has(soundKey(w));

/** Telugu "inka" (and "inko") is "more" — but also "and then", between two finished requests. */
const ALSO_KEYS = new Set(['inka', 'inko'].map(soundKey));
/** Joiners that also mean "more" when nothing comes before them. */
const MORE_JOINERS = new Set(['aur'].map(soundKey));

/**
 * "ullipaya okka kilo inka tomato ara kilo": an "inka" that comes straight after a request that
 * already has its product and amount, and straight before the next product, joins the two. Every
 * other "inka" ("tomato inka oka kilo", "inka tomato") still means more.
 */
function alsoAsJoiner(tags) {
  let seenProduct = false;
  return tags.map((x, i) => {
    if (x.t === 'PRODUCT') seenProduct = true;
    // Hindi "aur" is "and" — but with no product before it there is nothing to join, so it is
    // "more": "aur ek kilo tamatar", "ek kilo aur tamatar".
    if (
      x.t === 'JOIN' &&
      !seenProduct &&
      x.words.length === 1 &&
      MORE_JOINERS.has(soundKey(x.words[0]))
    )
      return { t: 'VERB', v: 'MORE', words: x.words };
    // "tamatar 2 kilo aur badhao", "do kilo aur daalo": "aur" straight before "increase" or "add",
    // with no product after it, is "more" too — the same tomato, two kilos more.
    if (
      x.t === 'JOIN' &&
      seenProduct &&
      x.words.length === 1 &&
      MORE_JOINERS.has(soundKey(x.words[0])) &&
      tags[i + 1]?.t === 'VERB' &&
      ['MORE', 'ADD'].includes(tags[i + 1].v)
    ) {
      let productAfter = false;
      for (let k = i + 1; k < tags.length && tags[k].t !== 'JOIN'; k++)
        if (tags[k].t === 'PRODUCT') productAfter = true;
      if (!productAfter) return { t: 'VERB', v: 'MORE', words: x.words };
    }
    // "tomato plus 2 kg": "plus" before an amount, with no product after it, is "more".
    if (x.t === 'JOIN' && x.words.length === 1 && x.words[0] === 'plus' && seenProduct) {
      let productAfter = false;
      for (let k = i + 1; k < tags.length && tags[k].t !== 'JOIN'; k++)
        if (tags[k].t === 'PRODUCT') productAfter = true;
      if (tags[i + 1]?.t === 'AMOUNT' && !productAfter)
        return { t: 'VERB', v: 'MORE', words: x.words };
    }
    if (x.t !== 'VERB' || x.v !== 'MORE' || x.words.length !== 1) return x;
    if (!ALSO_KEYS.has(soundKey(x.words[0]))) return x;
    const prev = tags[i - 1];
    const next = tags[i + 1];
    if (!prev || !next || prev.t !== 'AMOUNT' || next.t !== 'PRODUCT') return x;
    let hadProduct = false;
    for (let k = i - 2; k >= 0 && tags[k].t !== 'JOIN'; k--) {
      if (tags[k].t === 'PRODUCT') hadProduct = true;
    }
    return hadProduct ? { t: 'JOIN', words: x.words } : x;
  });
}

/** Cut the tags into requests at joiners. */
function splitAtJoiners(tags) {
  /** @type {any[][]} */
  const parts = [[]];
  let correct = false;
  for (const x of tags) {
    if (x.t === 'JOIN' || x.t === 'CORRECT') {
      parts.push([]);
      correct = correct || x.t === 'CORRECT';
      continue;
    }
    const part = parts[parts.length - 1];
    // The first piece after "sorry" / "no wait" replaces the request before it.
    if (!part.length && correct) {
      /** @type {any} */ (part).correct = true;
      correct = false;
    }
    part.push(x);
  }
  return parts.filter((p) => p.length);
}

/**
 * One part with several products in it → one request per product. Amounts go with the product
 * they sit next to: before it if the part starts with an amount ("1 kg tomato 2 kg onion"), else
 * after it ("tomato 1 kg onion 2 kg").
 */
function splitAtProducts(part) {
  const products = part.filter((x) => x.t === 'PRODUCT').length;
  if (products <= 1) return [part];
  const firstThing = part.find((x) => x.t === 'AMOUNT' || x.t === 'PRODUCT' || x.t === 'PEOPLE_N');
  const amountFirst = firstThing && firstThing.t !== 'PRODUCT';
  // Verbs said before the first product go with every piece ("remove tomato onion"); a verb said
  // later goes with its own piece ("2 kg tomatoes, no onions").
  const firstProduct = part.findIndex((x) => x.t === 'PRODUCT');
  const verbs = part.filter((x, i) => x.t === 'VERB' && i < firstProduct);
  const out = [];
  let cur = [];
  for (let i = 0; i < part.length; i++) {
    const x = part[i];
    if (x.t === 'VERB' && i < firstProduct) continue;
    if (amountFirst) {
      cur.push(x);
      if (x.t === 'PRODUCT') {
        out.push(cur);
        cur = [];
      }
    } else {
      if (x.t === 'PRODUCT' && cur.some((y) => y.t === 'PRODUCT')) {
        out.push(cur);
        cur = [];
      }
      cur.push(x);
    }
  }
  if (cur.length) {
    if (out.length && !cur.some((y) => y.t === 'PRODUCT')) out[out.length - 1].push(...cur);
    else out.push(cur);
  }
  // A piece without a verb of its own takes the leading ones: "remove tomato onion" removes both.
  const pieces = out.map((p) => (p.some((y) => y.t === 'VERB') ? p : [...verbs, ...p]));
  if (/** @type {any} */ (part).correct) /** @type {any} */ (pieces[0]).correct = true;
  return pieces;
}

const has = (part, t) => part.some((x) => x.t === t);
const first = (part, t) => part.find((x) => x.t === t);

/**
 * The verb a request goes by. A change of amount beats a plain add or set: "add 2 more kg",
 * "add one more kilo of tomato", "2 kilo aur daalo" are all "more"; "make it 1 kg more" too.
 */
function verbOf(part) {
  const verbs = part.filter((x) => x.t === 'VERB');
  if (verbs.length < 2) return verbs[0] || null;
  const change = verbs.find((x) => x.v === 'MORE' || x.v === 'LESS');
  if (change && verbs.every((x) => ['ADD', 'SET', 'MORE', 'LESS'].includes(x.v))) return change;
  return verbs[0];
}

/** "Enough" words that also end the conversation; with an amount they mean "only that much". */
const ENOUGH_KEYS = new Set(['bas', 'chaalu', 'chalu', 'saalu', 'salu'].map(soundKey));

/** @returns {{ intent: Intent, verb: string|null, verbFirst: boolean, bare: boolean }} */
function requestOf(rawPart) {
  // "ek kilo bas", "oka kilo chaalu": "just one kilo", not "stop".
  const part = has(rawPart, 'AMOUNT')
    ? rawPart.map((x) =>
        x.t === 'COMMAND' &&
        x.v === 'STOP' &&
        x.words.length === 1 &&
        ENOUGH_KEYS.has(soundKey(x.words[0]))
          ? { t: 'VERB', v: 'SET', words: x.words }
          : x,
      )
    : rawPart;
  const command = first(part, 'COMMAND');
  if (command)
    return {
      intent: { type: 'command', command: command.v },
      verb: null,
      verbFirst: false,
      bare: false,
    };

  const product = first(part, 'PRODUCT');
  const lang = first(part, 'LANG');
  if (lang && !product)
    return {
      intent: { type: 'language', lang: lang.v },
      verb: null,
      verbFirst: false,
      bare: false,
    };

  if (has(part, 'SEARCH')) {
    const rest = part.filter((x) => x.t !== 'SEARCH' && x.t !== 'VERB');
    const query = product ? product.product.name : rest.flatMap((x) => x.words).join(' ');
    if (query)
      return { intent: { type: 'search', query }, verb: null, verbFirst: false, bare: false };
  }

  const screen = first(part, 'SCREEN');
  if (screen && !product)
    return {
      intent: { type: 'navigate', screen: screen.v },
      verb: null,
      verbFirst: false,
      bare: false,
    };
  if (product && has(part, 'OPEN') && !has(part, 'AMOUNT') && !has(part, 'VERB')) {
    return {
      intent: { type: 'product', product: product.product },
      verb: null,
      verbFirst: false,
      bare: false,
    };
  }

  if (!product) {
    const words = part.filter((x) => x.t === 'WORD').flatMap((x) => x.words);
    let verbTag = verbOf(part);
    const amount = first(part, 'AMOUNT')?.v || null;
    // "remove 500 grams (of it)": take that much off, not all of it.
    if (verbTag?.v === 'REMOVE' && amount) verbTag = { ...verbTag, v: 'LESS' };
    const named = words.filter((w) => !isRef(w));
    const refers = words.length > named.length;
    // "make it 3 kg", "increase by 1 kg", "reduce that", "double it": the product last spoken about
    // (the session knows which). A bare "add 2 kg" still waits for its product.
    if (
      !named.length &&
      verbTag &&
      (refers ||
        (['MORE', 'LESS', 'SET', 'DOUBLE'].includes(verbTag.v) &&
          (amount || refers || verbTag.v !== 'SET')))
    ) {
      let op = verbTag.v;
      if (amount && has(part, 'TO') && op !== 'SET') op = 'SET';
      return {
        intent: { type: 'cart', op, product: null, ref: true, amount, people: null },
        verb: op,
        verbFirst: true,
        bare: false,
      };
    }
    return {
      intent: { type: 'unknown', words },
      verb: first(part, 'VERB')?.v || null,
      verbFirst: true,
      bare: false,
    };
  }

  const verbTag = verbOf(part);
  const amount = first(part, 'AMOUNT')?.v || null;
  // "remove 500 grams of tomato": take that much off, not all of it.
  const verb = verbTag ? (verbTag.v === 'REMOVE' && amount ? 'LESS' : verbTag.v) : null;
  const verbFirst = verbTag ? part.indexOf(verbTag) < part.indexOf(product) : false;
  const people = first(part, 'PEOPLE_N')?.v ?? null;
  let op = verb || (amount || people ? 'SET' : 'ENSURE');
  // "decrease tomato to 2 kg", "increase onion to 3 kg": a target, not a change.
  if (amount && verb && verb !== 'SET') {
    const to = part.findIndex((x) => x.t === 'TO');
    if (to >= 0 && to < part.indexOf(first(part, 'AMOUNT'))) op = 'SET';
  }
  // "make it 2 kg" without a number is just "have some".
  if (op === 'SET' && !amount && !people) op = 'ENSURE';
  return {
    intent: { type: 'cart', op, product: product.product, amount, people },
    verb,
    verbFirst,
    bare: !verb && !amount && people == null,
  };
}

/**
 * @param {string} transcript
 * @param {any} index  from buildProductIndex
 * @returns {Intent[]}
 */
export function parse(transcript, index) {
  const tags = alsoAsJoiner(joinAmounts(tag(transcript, index)));
  const parts = splitAtJoiners(tags).flatMap(splitAtProducts);
  /** @type {Array<ReturnType<typeof requestOf> & { correct: boolean, amount: any, people: any, dropped?: boolean, borrowed?: boolean }>} */
  const reqs = parts.map((part) => ({
    ...requestOf(part),
    dropped: false,
    borrowed: false,
    correct: !!(/** @type {any} */ (part).correct),
    amount: first(part, 'AMOUNT')?.v || null,
    people: first(part, 'PEOPLE_N')?.v ?? null,
  }));
  // Borrow verbs: forwards from a leading verb ("remove tomato and onion"), backwards onto bare
  // names from a trailing one ("tamatar aur pyaz hatao").
  for (let k = 1; k < reqs.length; k++) {
    const prev = reqs[k - 1];
    const cur = reqs[k];
    if (
      cur.intent.type === 'cart' &&
      !cur.verb &&
      prev.verb &&
      prev.verbFirst &&
      prev.intent.type === 'cart'
    ) {
      const op =
        cur.intent.amount || cur.intent.people != null
          ? prev.verb === 'SET'
            ? 'SET'
            : prev.verb
          : prev.verb;
      cur.intent = { ...cur.intent, op };
      cur.verb = prev.verb;
      cur.verbFirst = true;
      cur.bare = false;
      cur.borrowed = true;
    }
  }
  for (let k = reqs.length - 2; k >= 0; k--) {
    const cur = reqs[k];
    const next = reqs[k + 1];
    if (
      cur.intent.type === 'cart' &&
      cur.bare &&
      next.verb &&
      !next.verbFirst &&
      next.intent.type === 'cart'
    ) {
      cur.intent = { ...cur.intent, op: next.verb };
      cur.verb = next.verb;
    }
  }
  // "tomato 2 kilo, sorry 3 kilo" / "add tomato, no wait, onion": the piece after the correction
  // replaces the cart request before it.
  for (let k = 1; k < reqs.length; k++) {
    const cur = reqs[k];
    if (!cur.correct) continue;
    let p = k - 1;
    while (p >= 0 && reqs[p].dropped) p -= 1;
    const prev = p >= 0 ? reqs[p] : null;
    if (!prev || prev.intent.type !== 'cart') continue;
    const it = cur.intent;
    if (it.type === 'cart' && it.product) {
      // "…tomato 1 kg … brinjal, sorry, tomato 2 kg": a product said earlier in the sentence is the
      // one corrected; brinjal stays. A product not said before replaces the request just before.
      let q = k - 1;
      while (
        q >= 0 &&
        (reqs[q].dropped ||
          reqs[q].intent.type !== 'cart' ||
          reqs[q].intent.product?.id !== it.product.id)
      )
        q -= 1;
      const was = q >= 0 ? reqs[q] : prev;
      was.dropped = true;
      if (!cur.verb || cur.borrowed) {
        const op =
          was.intent.op === 'ENSURE' && (it.amount || it.people != null) ? 'SET' : was.intent.op;
        cur.intent = { ...it, op };
      }
    } else if ((cur.amount || cur.people != null) && !has(parts[k], 'PRODUCT')) {
      prev.dropped = true;
      // "…actually make it 3": its own verb; "…sorry 3 kilo": the verb before it.
      const own = cur.intent.type === 'cart' && cur.verb && !cur.borrowed ? cur.intent.op : null;
      const op = own || (prev.intent.op === 'ENSURE' ? 'SET' : prev.intent.op);
      // "2 kg … make it 3": the unit said before.
      const amount = cur.amount
        ? { ...cur.amount, unit: cur.amount.unit ?? prev.intent.amount?.unit ?? null }
        : null;
      cur.intent = { ...prev.intent, op, amount, people: cur.people };
      delete cur.intent.ref;
    }
  }
  // "don't add onion": takes back an earlier onion in this sentence and adds nothing itself.
  for (let k = 0; k < reqs.length; k++) {
    const it = reqs[k].intent;
    if (it.type !== 'cart' || it.op !== 'SKIP') continue;
    reqs[k].dropped = true;
    for (let j = k - 1; j >= 0; j--) {
      const o = reqs[j].intent;
      if (o.type === 'cart' && !reqs[j].dropped && (it.ref || o.product?.id === it.product?.id)) {
        reqs[j].dropped = true;
        if (it.ref) break;
      }
    }
  }
  // "unknown" words with an add/remove verb and nothing else: a product we do not sell, said as a
  // request. Keep them; the session shows "We don't have …" rather than searching.
  const intents = reqs
    .filter((r) => !r.dropped)
    .map((r) => r.intent)
    .map((it) => (it.type === 'unknown' && !it.words.length ? { type: 'pending' } : it));
  // A sentence that ends on "and" has finished its last request and begun another.
  if (tags.length && tags[tags.length - 1].t === 'JOIN') intents.push({ type: 'pending' });
  return intents;
}

/** Requests ready to act on: the placeholders for half-said ones removed. */
export const actionable = (intents) => intents.filter((it) => it.type !== 'pending');

/** A stable text for an intent, to tell whether the recogniser changed its mind about it. */
export function signature(intent) {
  if (!intent) return '';
  if (intent.type === 'cart') {
    const a = intent.amount ? `${intent.amount.value}${intent.amount.unit || ''}` : '';
    return `cart:${intent.op}:${intent.product ? intent.product.id : 'it'}:${a}:${intent.people ?? ''}`;
  }
  if (intent.type === 'command') return `cmd:${intent.command}`;
  if (intent.type === 'navigate') return `nav:${intent.screen}`;
  if (intent.type === 'product') return `product:${intent.product.id}`;
  if (intent.type === 'language') return `lang:${intent.lang}`;
  if (intent.type === 'search') return `search:${intent.query}`;
  if (intent.type === 'pending') return 'pending';
  if (intent.alone) return `alone:${intent.words.join(' ')}`;
  return `unknown:${intent.words.join(' ')}`;
}
