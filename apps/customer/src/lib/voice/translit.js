/**
 * Hindi (Devanagari) and Telugu script → plain Latin letters, and a sound key for matching.
 *
 * The phone's recogniser writes what it hears in the language it was asked for: "टमाटर" in Hindi,
 * "టమాటా" in Telugu, "tamatar" or "tomato" in Indian English. Everything the voice engine knows
 * (numbers, units, verbs, product names) is written once, in Latin letters, and every transcript is
 * turned into Latin letters first, so one word list serves all three languages and mixed speech.
 *
 * The sound key then forgets what spelling cannot agree on: long and short vowels ("aa"/"a",
 * "ee"/"i", "oo"/"u"), breathy consonants ("bh"/"b", "th"/"t"), "w"/"v", "z"/"j", doubled letters.
 * "Tamaatar", "tamatar" and "टमाटर" all key to "tamatar".
 *
 * Pure, no dependencies.
 */

// Independent vowels, consonants and vowel signs, Devanagari (U+0900) and Telugu (U+0C00) side by
// side. Both blocks follow the same Indian-script layout, so one table indexed by offset serves both.
const VOWELS = {
  0x05: 'a',
  0x06: 'aa',
  0x07: 'i',
  0x08: 'ii',
  0x09: 'u',
  0x0a: 'uu',
  0x0b: 'ri',
  0x0d: 'e',
  0x0e: 'e',
  0x0f: 'e',
  0x10: 'ai',
  0x11: 'o',
  0x12: 'o',
  0x13: 'o',
  0x14: 'au',
};
const SIGNS = {
  0x3e: 'aa',
  0x3f: 'i',
  0x40: 'ii',
  0x41: 'u',
  0x42: 'uu',
  0x43: 'ri',
  0x45: 'e',
  0x46: 'e',
  0x47: 'e',
  0x48: 'ai',
  0x49: 'o',
  0x4a: 'o',
  0x4b: 'o',
  0x4c: 'au',
};
const CONS = {
  0x15: 'k',
  0x16: 'kh',
  0x17: 'g',
  0x18: 'gh',
  0x19: 'n',
  0x1a: 'ch',
  0x1b: 'chh',
  0x1c: 'j',
  0x1d: 'jh',
  0x1e: 'n',
  0x1f: 't',
  0x20: 'th',
  0x21: 'd',
  0x22: 'dh',
  0x23: 'n',
  0x24: 't',
  0x25: 'th',
  0x26: 'd',
  0x27: 'dh',
  0x28: 'n',
  0x29: 'n',
  0x2a: 'p',
  0x2b: 'ph',
  0x2c: 'b',
  0x2d: 'bh',
  0x2e: 'm',
  0x2f: 'y',
  0x30: 'r',
  0x31: 'r',
  0x32: 'l',
  0x33: 'l',
  0x34: 'l',
  0x35: 'v',
  0x36: 'sh',
  0x37: 'sh',
  0x38: 's',
  0x39: 'h',
  // Devanagari nukta letters (क़ ख़ ग़ ज़ ड़ ढ़ फ़ य़)
  0x58: 'k',
  0x59: 'kh',
  0x5a: 'g',
  0x5b: 'z',
  0x5c: 'r',
  0x5d: 'rh',
  0x5e: 'f',
  0x5f: 'y',
};
const VIRAMA = 0x4d;
const ANUSVARA = 0x02;
const VISARGA = 0x03;
const CANDRABINDU = 0x01;
const NUKTA = 0x3c;

/** Which script a code point is in, and its offset within the block. */
function scriptOf(cp) {
  if (cp >= 0x0900 && cp <= 0x097f) return { s: 'deva', o: cp - 0x0900 };
  if (cp >= 0x0c00 && cp <= 0x0c7f) return { s: 'telu', o: cp - 0x0c00 };
  return null;
}

/** Devanagari and Telugu digits → 0-9. */
const DIGIT = (cp) => {
  if (cp >= 0x0966 && cp <= 0x096f) return String(cp - 0x0966);
  if (cp >= 0x0c66 && cp <= 0x0c6f) return String(cp - 0x0c66);
  return null;
};

/**
 * One word of Devanagari or Telugu → Latin letters.
 * Hindi drops the silent final "a" ("टमाटर" is "tamatar", not "tamatara"); Telugu keeps it ("అర" is
 * "ara").
 */
function wordToLatin(word) {
  let out = '';
  let pendingA = false; // a consonant was written and still carries its built-in "a"
  let script = null;
  const cps = Array.from(word).map((ch) => ch.codePointAt(0));
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    const d = DIGIT(cp);
    if (d != null) {
      if (pendingA) out += 'a';
      pendingA = false;
      out += d;
      continue;
    }
    const sc = scriptOf(cp);
    if (!sc) {
      if (pendingA) out += 'a';
      pendingA = false;
      out += String.fromCodePoint(cp);
      continue;
    }
    script = script || sc.s;
    const o = sc.o;
    if (o === NUKTA) continue;
    if (CONS[o] != null) {
      if (pendingA) out += 'a';
      out += CONS[o];
      pendingA = true;
      continue;
    }
    if (SIGNS[o] != null) {
      out += SIGNS[o];
      pendingA = false;
      continue;
    }
    if (o === VIRAMA) {
      pendingA = false;
      continue;
    }
    if (VOWELS[o] != null) {
      if (pendingA) out += 'a';
      pendingA = false;
      out += VOWELS[o];
      continue;
    }
    if (o === ANUSVARA || o === CANDRABINDU) {
      if (pendingA) out += 'a';
      pendingA = false;
      // Telugu ends words on it as "m": "అల్లం" is allam, "మాంసం" maamsam, "బాదం" badam.
      out += sc.s === 'telu' && i === cps.length - 1 ? 'm' : 'n';
      continue;
    }
    if (o === VISARGA) {
      if (pendingA) out += 'a';
      pendingA = false;
      out += 'h';
      continue;
    }
    // Anything else in the block (signs we do not need): skip.
  }
  if (pendingA && script === 'telu') out += 'a';
  // Hindi keeps the "a" of a final consonant cluster's last letter only after a half letter; the
  // common case — a word ending in a full consonant — drops it, which is what pendingA=false does.
  return out;
}

/**
 * English words said while the phone listens in Hindi or Telugu come back in that script: "make it
 * one kg" is written "मेक इट वन केजी" ("mek it van keji"), "add" is "ऐड" or "ఆడ్", "increase" is
 * "इंक्रीज़". Each is turned back into the English word, so every English word the voice engine
 * knows works in all three languages. Written here as the recogniser writes them; the Latin keys
 * come from the same transliteration, so they always agree with what is heard.
 */
const SCRIPT_ENGLISH = {
  make: ['मेक', 'మేక్'],
  add: ['ऐड', 'एड', 'ఆడ్', 'యాడ్', 'అడ్'],
  increase: ['इंक्रीज़', 'इंक्रीज', 'इन्क्रीज़', 'इंक्रीस', 'ఇంక్రీజ్', 'ఇంక్రీస్'],
  decrease: ['डिक्रीज़', 'डिक्रीज', 'डिक्रीस', 'డిక్రీజ్', 'డిక్రీస్'],
  reduce: ['रिड्यूस', 'रेड्यूस', 'रिड्यूज़', 'రెడ్యూస్', 'రిడ్యూస్'],
  remove: ['रिमूव', 'रिमूव़', 'रिमोव', 'రిమూవ్'],
  delete: ['डिलीट', 'డిలీట్'],
  change: ['चेंज', 'చేంజ్', 'ఛేంజ్'],
  set: ['सेट', 'సెట్'],
  more: ['मोर', 'మోర్'],
  less: ['लेस', 'లెస్'],
  plus: ['प्लस', 'ప్లస్'],
  minus: ['माइनस', 'మైనస్'],
  only: ['ओनली', 'ఓన్లీ'],
  just: ['जस्ट', 'జస్ట్'],
  extra: ['एक्स्ट्रा', 'ఎక్స్ట్రా', 'ఎక్స్‌ట్రా'],
  double: ['डबल', 'డబుల్'],
  by: ['बाय', 'బై'],
  it: ['इट', 'ఇట్'],
  that: ['दैट', 'डैट', 'దట్', 'దాట్'],
  this: ['दिस', 'దిస్'],
  same: ['सेम', 'సేమ్'],
  one: ['वन', 'వన్'],
  // "टू" is "to" or "two"; the engine decides which by what follows, as for the English word.
  to: ['टू', 'టూ', 'టు'],
  three: ['थ्री', 'త్రీ'],
  four: ['फोर', 'फ़ोर', 'ఫోర్'],
  five: ['फाइव', 'फ़ाइव', 'ఫైవ్'],
  six: ['सिक्स', 'సిక్స్'],
  seven: ['सेवन', 'సెవెన్'],
  eight: ['एइट', 'ఎయిట్'],
  nine: ['नाइन', 'నైన్'],
  ten: ['टेन', 'టెన్'],
  twenty: ['ट्वेंटी', 'ట్వంటీ', 'ట్వెంటీ'],
  fifty: ['फिफ्टी', 'ఫిఫ్టీ'],
  hundred: ['हंड्रेड', 'హండ్రెడ్'],
  half: ['हाफ', 'हाफ़', 'హాఫ్'],
  quarter: ['क्वार्टर', 'క్వార్టర్'],
  piece: ['पीस', 'పీస్'],
  pieces: ['पीसेस', 'పీసెస్'],
  dozen: ['डज़न', 'डजन', 'డజన్'],
  bunch: ['बंच', 'బంచ్'],
  packet: ['पैकेट', 'ప్యాకెట్'],
  basket: ['बास्केट', 'బాస్కెట్'],
  cart: ['कार्ट', 'కార్ట్'],
  clear: ['क्लियर', 'క్లియర్'],
  checkout: ['चेकआउट', 'చెక్అవుట్', 'చెకౌట్'],
  undo: ['अनडू', 'అన్డూ'],
  stop: ['स्टॉप', 'స్టాప్'],
  order: ['ऑर्डर', 'ఆర్డర్'],
  orders: ['ऑर्डर्स', 'ఆర్డర్స్'],
  please: ['प्लीज़', 'प्लीज', 'ప్లీజ్'],
  and: ['एंड', 'ఎండ్', 'అండ్'],
  want: ['वांट', 'వాంట్'],
  need: ['नीड', 'నీడ్'],
  give: ['गिव', 'గివ్'],
  put: ['पुट', 'పుట్'],
  again: ['अगेन', 'అగైన్'],
  open: ['ओपन', 'ఓపెన్'],
  search: ['सर्च', 'సెర్చ్'],
};
/** @type {Map<string, string> | null} */
let SCRIPT_ENGLISH_MAP = null;
function scriptEnglish(latin) {
  if (!SCRIPT_ENGLISH_MAP) {
    SCRIPT_ENGLISH_MAP = new Map();
    for (const [en, spellings] of Object.entries(SCRIPT_ENGLISH))
      for (const sp of spellings)
        SCRIPT_ENGLISH_MAP.set(wordToLatin(sp.normalize('NFC').replace(/[\u200c\u200d]/g, '')), en);
  }
  return SCRIPT_ENGLISH_MAP.get(latin) ?? latin;
}

/** Any text → lower-case Latin letters, digits and single spaces. */
export function toLatin(text) {
  return String(text || '')
    .normalize('NFC')
    .split(/(\s+)/)
    .map((w) =>
      /[ऀ-ॿఀ-౿]/.test(w) ? scriptEnglish(wordToLatin(w.replace(/[\u200c\u200d]/g, ''))) : w,
    )
    .join('')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // é → e
    .replace(/[’'`]/g, '')
    .replace(/(\d),(\d{3})/g, '$1$2') // 1,000 → 1000
    .replace(/(\d)\s*\.\s*(\d)/g, '$1.$2') // "1 . 5" → 1.5
    .replace(/[^a-z0-9.\s]/g, ' ')
    .replace(/(^|\s)\.|\.(\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The sound of a Latin word, with spelling differences removed. Used only for comparing, never
 * shown.
 */
export function soundKey(word) {
  return (
    String(word || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .replace(/ph/g, 'f')
      .replace(/([kgcjtdpb])h/g, '$1') // breathy consonants: bh → b, th → t
      .replace(/sh/g, 's')
      .replace(/w/g, 'v')
      .replace(/z/g, 'j')
      .replace(/q/g, 'k')
      .replace(/x/g, 'ks')
      .replace(/ck/g, 'k')
      .replace(/c(?=[eiy])/g, 's')
      .replace(/c/g, 'k')
      .replace(/ee|ii|ie|ea/g, 'i')
      .replace(/oo|uu|ou/g, 'u')
      .replace(/aa/g, 'a')
      // A nasal before a consonant is one sound however it is written (Hindi and Telugu use one
      // mark for both): "kukunbar" is cucumber, "maansam" (మాంసం) is mamsam.
      .replace(/m(?=[^aeiou])/g, 'n')
      .replace(/y$/g, 'i')
      .replace(/(.)\1+/g, '$1')
  ); // doubled letters
}

/** Edit distance, two rows at a time. */
export function editDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** 0..1: how alike two sound keys are. */
export function likeness(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}
