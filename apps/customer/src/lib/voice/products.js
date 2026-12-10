/**
 * Finding products in what was said.
 *
 * Every product is known by its English name, its aliases from the catalogue (Telugu and Hindi names
 * in both scripts, as the admin console keeps them) and its per-language names. Each is turned into
 * Latin letters and a sound key once per catalogue, so "టమాటా", "tamatar", "tomatoes" and "tomato"
 * all find Tomato. Up to three spoken words can make one name ("green chilli", "arati pandu").
 *
 * Pure: give it the catalogue's products, get back a finder.
 */
import { likeness, soundKey, toLatin } from './translit';

/**
 * Everyday names the catalogue may not carry, by a word in the product's English name. Kept short:
 * the catalogue's own aliases are the real list, edited in the admin console.
 */
const EXTRA_NAMES = {
  brinjal: ['eggplant', 'aubergine', 'brinjals', 'baingan', 'bengan', 'baigan', 'vankaya'],
  'ladys finger': ['okra', 'ladies finger', 'lady finger', 'bhindi', 'bendakaya'],
  coriander: ['cilantro', 'dhaniya', 'dhania', 'kothimeera', 'kotimiri'],
  lemon: ['lime', 'limes', 'lemons', 'nimbu', 'nimmakaya'],
  'green chilli': [
    'chilli',
    'chillies',
    'chilies',
    'chili',
    'mirchi',
    'hari mirchi',
    'green chillies',
    'mirapakaya',
  ],
  potato: [
    'potatoes',
    'aloo',
    'alu',
    'aalu',
    'bangaladumpa',
    'bangala dumpa',
    'alugadda',
    'alu gadda',
  ],
  tomato: ['tomatoes', 'tamatar', 'tamatar', 'tamata', 'tomatolu'],
  onion: [
    'onions',
    'pyaz',
    'pyaaz',
    'kanda',
    'ullipaya',
    'ulligadda',
    'ulli gadda',
    'ulli',
    'ullipayalu',
    'aniyan',
    'oniyan',
    'anian',
  ],
  banana: ['bananas', 'kela', 'kele', 'arati pandu', 'aratipandlu', 'arati pallu'],
  spinach: ['palak', 'palakura', 'paalakura'],
  'mint leaves': ['mint', 'pudina', 'pudeena'],
  'curry leaves': ['curry leaf', 'kadi patta', 'kari patta', 'karivepaku'],
  cucumber: ['cucumbers', 'kheera', 'khira', 'dosakaya'],
  carrot: ['carrots', 'gajar', 'gajjar'],
  cabbage: ['patta gobhi', 'band gobhi', 'cabbage'],
  cauliflower: ['phool gobhi', 'gobhi', 'gobi', 'cauli flower'],
  ginger: ['adrak', 'allam'],
  garlic: ['lehsun', 'lahsun', 'velluli', 'vellulli', 'ellipaya', 'ellipayalu'],
  'bottle gourd': ['lauki', 'ghiya', 'sorakaya', 'anapakaya'],
  'bitter gourd': ['karela', 'kakarakaya'],
  'ridge gourd': ['turai', 'tori', 'beerakaya'],
  'snake gourd': ['chichinda', 'potlakaya'],
  pumpkin: ['kaddu', 'gummadikaya'],
  'green peas': ['peas', 'matar', 'mutter', 'batani', 'pachi batani'],
  pomegranate: ['anar', 'danimma', 'danimma pandu'],
  guava: ['amrood', 'amrud', 'jama', 'jamakaya', 'jama pandu'],
  'green grapes': ['grapes', 'angoor', 'angur', 'draksha'],
  papaya: ['papita', 'boppayi', 'boppayi pandu'],
  'french beans': ['beans', 'green beans', 'phali'],
  radish: ['mooli', 'muli', 'mullangi'],
  beetroot: ['beet', 'chukandar'],
  drumstick: [
    'drumsticks',
    'drum stick',
    'drum sticks',
    'moringa',
    'sahjan',
    'munagakaya',
    'munakkaya',
  ],
  okra: ['ladies finger', 'lady finger', 'ladys finger', 'lediij fingar', 'bhindi', 'bendakaya'],
  capsicum: [
    'bell pepper',
    'shimla mirch',
    'shimla mirchi',
    'simla mirchi',
    'bengaluru mirchi',
    'bangalore mirchi',
  ],
  'ivy gourd': ['kundru', 'kundaru', 'tindora', 'tondli', 'dondakaya'],
  'fenugreek leaves': ['methi', 'menthikura', 'menthi kura', 'menthi aaku'],
  'sweet corn': ['corn', 'makka', 'makai', 'bhutta', 'mokkajonna'],
  'raw banana': ['plantain', 'kaccha kela', 'aratikaya'],
  'cluster beans': ['gawar', 'guar', 'goruchikkudu'],
  'soaked almonds': ['almonds', 'almond', 'badam'],
  prawns: ['prawn', 'shrimp', 'jhinga', 'royyalu'],
  'chicken curry cut': ['chicken', 'murga', 'murgi', 'kodi', 'kodi kura', 'kodi mamsam'],
  'mutton curry cut': ['mutton', 'gosht', 'mamsam', 'goat meat'],
  'country eggs': [
    'eggs',
    'egg',
    'anda',
    'ande',
    'desi ande',
    'guddu',
    'gudlu',
    'kodi gudlu',
    'natu kodi gudlu',
  ],
};

/**
 * An English name as it comes back once said aloud and written in Hindi or Telugu letters:
 * "ginger" → "jinjar" (जिंजर), "cabbage" → "kaibej" (कैबेज), "carrot" → "kairet". The spelling rules
 * English needs and Indian scripts do not: soft c and g, silent final e, "ph", "ck", "oo", "ea".
 */
export function spokenEnglish(latin) {
  return latin
    .replace(/tion\b/g, 'shan')
    .replace(/dge/g, 'j')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/qu/g, 'kv')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c(?!h)/g, 'k')
    .replace(/g(?=[eiy])/g, 'j')
    .replace(/x/g, 'ks')
    .replace(/oo/g, 'u')
    .replace(/ee|ea/g, 'i')
    .replace(/ou|aw|au/g, 'o')
    .replace(/([^aeiou ])e\b/g, '$1')
    .replace(/y\b/g, 'i');
}

/**
 * The consonants of a name, in order: what survives however the vowels are written. "onion" and
 * "aniyan" (ओनियन), "carrot" and "kairet", "chicken" and "chikan", "mutton" and "matan" agree here
 * when no spelling does. Only a last resort for words nothing else matched (see findProductAt).
 */
export function skeleton(latin) {
  const w = String(latin || '').replace(/[^a-z]/g, '');
  if (!w) return '';
  const start = /^[aeiou]/.test(w) ? 'V' : '';
  return (
    start +
    w
      .replace(/ph/g, 'f')
      .replace(/([kgcjtdpbs])h/g, '$1')
      .replace(/z/g, 's')
      .replace(/x/g, 'ks')
      .replace(/q/g, 'k')
      .replace(/ck/g, 'k')
      .replace(/c/g, 'k')
      .replace(/w/g, 'v')
      .replace(/[aeiouyh]/g, '')
      .replace(/m/g, 'n')
      .replace(/(.)\1+/g, '$1')
  );
}

/** Telugu plurals: "tamotaalu", "kyaaratlu", "vankaayalu" are the name with "-lu" on the end. */
const teluguSingular = (w) => (w.length >= 6 ? w.replace(/(aa|a|u)?l?lu$/, '') : w);

const MAX_WORDS = 3;

/** How alike a heard word must be to a name, by how long the name is. */
function threshold(len) {
  if (len <= 3) return 1; // "aloo" is fine; "pan"/"pav" must be exact
  if (len <= 5) return 0.79;
  return 0.74;
}

/**
 * @param {Array<{id:string,name:string,aliases?:string[],names?:Record<string,string>,unit?:string,isActive?:boolean}>} products
 */
export function buildProductIndex(products) {
  const entries = [];
  for (const p of products || []) {
    if (!p || !p.id || p.isActive === false) continue;
    const latinName = toLatin(p.name);
    const raw = [p.name, ...(p.aliases || []), ...Object.values(p.names || {})];
    for (const [word, extra] of Object.entries(EXTRA_NAMES)) {
      if (latinName === word || latinName === word.replace(/ /g, '')) raw.push(...extra);
    }
    // The English name as it is written back in Hindi or Telugu letters ("jinjar" for ginger).
    raw.push(spokenEnglish(latinName));
    const seen = new Set();
    const seenSkel = new Set();
    for (const r of raw) {
      const latin = toLatin(r);
      if (!latin) continue;
      const forms = [latin];
      // English plurals: "tomatoes", "chillies", "lemons".
      if (/[a-z]$/.test(latin) && !/s$/.test(latin)) forms.push(`${latin}s`, `${latin}es`);
      for (const f of forms) {
        const words = f.split(' ');
        if (words.length > MAX_WORDS) continue;
        const key = soundKey(words.join(''));
        // The same sound as one word or two ("drumstick", "drum stick") are both kept: how many
        // words a name has decides what it may swallow.
        if (!key || seen.has(`${key}/${words.length}`)) continue;
        seen.add(`${key}/${words.length}`);
        entries.push({ product: p, key, words: words.length });
      }
      // Names typed in Latin letters (English, and Hindi or Telugu spelt out) also keep their
      // consonants, as written and as spoken English, for the last-resort match.
      if (
        /[^a-z ]/.test(
          String(r)
            .toLowerCase()
            .replace(/[’'`.-]/g, ''),
        )
      )
        continue;
      for (const f of new Set([latin, spokenEnglish(latin)])) {
        const words = f.split(' ');
        const skel = skeleton(words.join(''));
        if (words.length > MAX_WORDS || skel.replace('V', '').length < 3) continue;
        if (seenSkel.has(skel)) continue;
        seenSkel.add(skel);
        entries.push({
          product: p,
          skel,
          words: words.length,
          len: soundKey(words.join('')).length,
        });
      }
    }
  }
  return entries;
}

/**
 * The best product name starting at `start` in the list of heard words.
 * @param {ReturnType<typeof buildProductIndex>} index
 * @param {string[]} words  Latin, lower case
 * @param {number} start
 * @returns {{ product: any, len: number, score: number } | null}
 */
/**
 * Results per index for a window of heard words. The recogniser resends the whole sentence many
 * times a second, so the same windows come back again and again; matching each one once keeps a
 * long sentence as quick to read as a short one (on a phone the uncached search took most of a
 * second per partial sentence once it ran to forty words, and the app stopped responding).
 * @type {WeakMap<object, Map<string, any>>}
 */
const SEEN = new WeakMap();

export function productAt(index, words, start) {
  let cache = SEEN.get(index);
  if (!cache) SEEN.set(index, (cache = new Map()));
  const window = words.slice(start, start + MAX_WORDS).join(' ');
  if (cache.has(window)) return cache.get(window);
  const found = findProductAt(index, words, start);
  if (cache.size > 5000) cache.clear();
  cache.set(window, found);
  return found;
}

function findProductAt(index, words, start) {
  let best = null;
  for (let len = Math.min(MAX_WORDS, words.length - start); len >= 1; len--) {
    const span = words.slice(start, start + len);
    // Numbers are never part of a name ("6 bananas" is six of Banana).
    if (span.some((w) => /\d/.test(w))) continue;
    const heard = soundKey(span.join(''));
    if (!heard) continue;
    // "tamotaalu" is "tamota" said of many; tried second, and trusted a little less.
    const single = soundKey(
      span
        .slice(0, -1)
        .concat(teluguSingular(span[len - 1]))
        .join(''),
    );
    /** @type {Array<[string, number]>} */
    const tries = [[heard, 1]];
    if (single && single !== heard) tries.push([single, 0.97]);
    for (const e of index) {
      if (!e.key) continue;
      // More words heard than the name has means a neighbouring word is being swallowed ("add
      // tomato" is not a product called "addtomato"). Fewer is fine: "aratipandu" is "arati pandu".
      if (len > e.words) continue;
      for (const [h, weight] of tries) {
        const score = likeness(h, e.key) * weight;
        if (score < threshold(Math.max(h.length, e.key.length))) continue;
        // A longer phrase wins a near-tie: "green chilli" over "green" + something.
        const rank = score + len * 0.03;
        if (!best || rank > best.rank) best = { product: e.product, len, score, rank };
      }
    }
  }
  if (best) return { product: best.product, len: best.len, score: best.score };
  // Last resort: the same consonants in the same order, for an English name written in Hindi or
  // Telugu letters ("ओनियन" for onion, "కేరట్" for carrot). Exact, at least three consonants, about
  // as long as the name, and a whole name only (as many words as it has): never part of a phrase.
  for (let len = Math.min(MAX_WORDS, words.length - start); len >= 1; len--) {
    const span = words.slice(start, start + len);
    if (span.some((w) => /\d/.test(w))) continue;
    const joined = span.join('');
    if (joined.length < 4) continue;
    const heardLen = soundKey(joined).length;
    const skels = new Set([
      skeleton(joined),
      skeleton(span.slice(0, -1).join('') + teluguSingular(span[len - 1])),
    ]);
    for (const e of index) {
      if (!e.skel || e.words !== len || !skels.has(e.skel)) continue;
      const ratio = heardLen / e.len;
      if (ratio < 0.6 || ratio > 1.67) continue;
      return { product: e.product, len, score: 0.8 };
    }
  }
  return null;
}
