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
  brinjal: ['eggplant', 'aubergine', 'brinjals', 'baingan', 'vankaya'],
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
  potato: ['potatoes', 'aloo', 'alu', 'aalu', 'bangaladumpa', 'alugadda'],
  tomato: ['tomatoes', 'tamatar', 'tamatar', 'tamata', 'tomatolu'],
  onion: ['onions', 'pyaz', 'pyaaz', 'kanda', 'ullipaya', 'ulligadda', 'ullipayalu'],
  banana: ['bananas', 'kela', 'kele', 'arati pandu', 'aratipandlu', 'arati pallu'],
  spinach: ['palak', 'palakura', 'paalakura'],
  'mint leaves': ['mint', 'pudina', 'pudeena'],
  'curry leaves': ['curry leaf', 'kadi patta', 'kari patta', 'karivepaku'],
  cucumber: ['cucumbers', 'kheera', 'khira', 'dosakaya'],
  carrot: ['carrots', 'gajar', 'gajjar'],
  cabbage: ['patta gobhi', 'band gobhi', 'cabbage'],
  cauliflower: ['phool gobhi', 'gobhi', 'gobi', 'cauli flower'],
  ginger: ['adrak', 'allam'],
  garlic: ['lehsun', 'lahsun', 'velluli', 'vellulli'],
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
  drumstick: ['drumsticks', 'moringa', 'sahjan', 'munagakaya', 'munakkaya'],
};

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
    const seen = new Set();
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
        if (!key || seen.has(key)) continue;
        seen.add(key);
        entries.push({ product: p, key, words: words.length });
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
    for (const e of index) {
      // More words heard than the name has means a neighbouring word is being swallowed ("add
      // tomato" is not a product called "addtomato"). Fewer is fine: "aratipandu" is "arati pandu".
      if (len > e.words) continue;
      const score = likeness(heard, e.key);
      if (score < threshold(Math.max(heard.length, e.key.length))) continue;
      // A longer phrase wins a near-tie: "green chilli" over "green" + something.
      const rank = score + len * 0.03;
      if (!best || rank > best.rank) best = { product: e.product, len, score, rank };
    }
  }
  return best ? { product: best.product, len: best.len, score: best.score } : null;
}
