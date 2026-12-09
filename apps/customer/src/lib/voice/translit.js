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
      out += 'n';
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

/** Any text → lower-case Latin letters, digits and single spaces. */
export function toLatin(text) {
  return String(text || '')
    .normalize('NFC')
    .split(/(\s+)/)
    .map((w) => (/[ऀ-ॿఀ-౿]/.test(w) ? wordToLatin(w) : w))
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
  return String(word || '')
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
    .replace(/y$/g, 'i')
    .replace(/(.)\1+/g, '$1'); // doubled letters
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
