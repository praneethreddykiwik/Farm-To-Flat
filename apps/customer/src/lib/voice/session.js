/**
 * Acting while the shopper is still talking.
 *
 * The recogniser sends the whole sentence so far, many times a second, and it changes its mind
 * ("two kilo" becomes "tomato kilo" becomes "tomato 2 kilo"). The session keeps a list of what it
 * has done for this sentence, one entry per request, and on every new transcript:
 *
 *   - works out the requests again (parse.js);
 *   - keeps every entry whose request is unchanged;
 *   - undoes, newest first, every entry from the first one that changed;
 *   - does the requests from there on.
 *
 * So the basket follows the sentence as it is spoken, and ends exactly where the final sentence
 * says, however often the recogniser rewrote it on the way.
 *
 * Basket changes happen as soon as a request is finished (the next "and", or another product, has
 * been heard). The request still being spoken waits until the shopper pauses. Things that cannot
 * be taken back mid-sentence (opening a screen, checkout, clearing the basket, undo, changing the
 * language) also wait for the pause.
 *
 * "Undo" takes back the last basket change, even one from an earlier sentence.
 *
 * A "final" sentence is not trusted to be over. Since iOS 18 the phone's recogniser marks a result
 * final at every short pause yet goes on sending the same sentence, longer. Forgetting the sentence
 * at each of those (as this once did) made every later partial do the whole sentence again: "10 kg
 * of okra" became 20, 30… 80 kg, and the flood of basket writes froze the app. So a sentence stays
 * open while what is heard still starts the same way, and is closed only when a new one begins,
 * when listening ends, or when the panel says so (commit).
 *
 * "it" ("make it 2 kg", "increase that by 1 kg", "double it") is the product last spoken about.
 *
 * Pure apart from what `exec` does; the screen supplies `exec`.
 */
import { actionable, parse, signature } from './parse';
import { defaultQty, peopleQty, roundToStep, stepOf, toProductQty } from './quantity';

/**
 * @typedef {{
 *   getQty: (productId: string) => number,
 *   setQty: (product: any, qty: number) => void,
 *   basket: () => Array<{ product: any, qty: number }>,
 *   navigate: (screen: string) => void,
 *   openProduct: (product: any) => void,
 *   search: (query: string) => void,
 *   setLanguage: (lang: string) => void,
 *   repeatLast: () => Promise<boolean> | boolean,
 *   checkout: () => void,
 *   track: () => void,
 *   cancelOrder: () => void,
 *   stop: () => void,
 * }} Exec
 *
 * @typedef {{ sig: string, kind: string, product?: any, before?: number, after?: number,
 *   screen?: string, lang?: string, query?: string, words?: string[], command?: string,
 *   undo?: () => void, undone?: boolean, count?: number, at: number }} Effect
 */

const EARLY = (intent) => intent.type === 'cart';

/** Words of a transcript, for telling one sentence from the next. */
const wordsOf = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/**
 * Is `next` the same sentence as `prev`, heard again (longer, or with a word or two rewritten)?
 * A new sentence starts differently.
 */
export function sameSentence(prev, next) {
  if (!prev.length || !next.length) return false;
  const n = Math.min(prev.length, next.length);
  // A much shorter transcript is a new sentence, even if it happens to start the same way.
  if (next.length < prev.length - 2) return false;
  let differ = 0;
  for (let k = 0; k < n; k++) if (prev[k] !== next[k]) differ += 1;
  if (prev[0] !== next[0] && n <= 3) return false;
  return differ <= Math.max(0, Math.floor(n / 4));
}

/**
 * @param {{ index: any, exec: Exec, household?: any, searchUnknown?: boolean, now?: () => number }} opts
 *   index, exec and household may each be given as a function returning the current one, so the
 *   panel can keep one session while the catalogue or the family/just-me choice changes; a new
 *   session in mid-sentence would do the whole sentence again.
 *   searchUnknown: a word on its own that is not in the shop opens search (default). The voice panel
 *   turns it off and lists such words apart instead.
 */
/** A rewrite this soon after a final is the recogniser correcting itself. */
const ECHO_MS = 1500;

export function createVoiceSession({
  index: indexOf,
  exec: execOf,
  household: householdOf = null,
  searchUnknown = true,
  now = () => Date.now(),
}) {
  const current = (x) => (typeof x === 'function' ? x() : x);
  const exec = /** @type {Exec} */ (new Proxy({}, { get: (_t, key) => current(execOf)?.[key] }));
  const getHousehold = () => current(householdOf);
  /** The words of the sentence `live` belongs to. */
  let liveWords = /** @type {string[]} */ ([]);
  /** Words of sentences already finished, in case they are sent again ahead of a new one. */
  let doneWords = /** @type {string[]} */ ([]);
  /** When the sentence in hand was last reported final (0: not since it began). */
  let finalAt = 0;
  /** Basket changes from earlier sentences, oldest first, for "undo". @type {Effect[]} */
  let history = [];
  /** What this sentence has done so far, one per request. @type {Effect[]} */
  let live = [];
  /** Everything shown to the shopper, newest last. @type {Effect[]} */
  let shown = [];
  let seq = 0;

  const setTo = (product, qty, sig, kindIfZero = 'removed') => {
    const before = exec.getQty(product.id) || 0;
    const after = Math.max(0, qty);
    if (after !== before) exec.setQty(product, after);
    return {
      sig,
      kind:
        after === before
          ? after > 0
            ? 'unchanged'
            : 'notInBasket'
          : after === 0
            ? kindIfZero
            : before === 0
              ? 'added'
              : 'changed',
      product,
      before,
      after,
      undo: after !== before ? () => exec.setQty(product, before) : undefined,
      at: ++seq,
    };
  };

  /** @returns {Effect} */
  /** The product last spoken about: earlier in this sentence, else the last change before it. */
  function lastProduct() {
    for (let k = live.length - 1; k >= 0; k--) if (live[k].product) return live[k].product;
    for (let k = history.length - 1; k >= 0; k--) if (history[k].product) return history[k].product;
    for (let k = shown.length - 1; k >= 0; k--) if (shown[k].product) return shown[k].product;
    return null;
  }

  function cartEffect(intent, sig) {
    const { op } = intent;
    const product = intent.product || lastProduct();
    if (!product) return { sig, kind: 'notUnderstood', words: [], at: ++seq };
    const cur = exec.getQty(product.id) || 0;
    // Not harvested today: nothing can be added, so say so rather than try and fail.
    const soldOut = !!product.availability && product.availability !== 'AVAILABLE';
    if (soldOut && op !== 'LESS' && op !== 'REMOVE' && !(op === 'ENSURE' && cur > 0))
      return { sig, kind: 'soldOut', product, before: cur, after: cur, at: ++seq };
    const step = stepOf(product);
    const said = intent.amount
      ? toProductQty(product, intent.amount)
      : intent.people != null
        ? peopleQty(product, intent.people)
        : 0;
    switch (op) {
      case 'SET':
        return setTo(product, said || defaultQty(product, getHousehold()), sig);
      case 'ADD':
        return setTo(
          product,
          roundToStep(
            product,
            cur + (said || (cur > 0 ? step : defaultQty(product, getHousehold()))),
          ),
          sig,
        );
      case 'MORE':
        return setTo(
          product,
          roundToStep(
            product,
            cur + (said || (cur > 0 ? step : defaultQty(product, getHousehold()))),
          ),
          sig,
        );
      case 'LESS':
        return setTo(
          product,
          cur - (said || step) <= 0 ? 0 : roundToStep(product, cur - (said || step)),
          sig,
        );
      case 'REMOVE':
        return setTo(product, said && said < cur ? roundToStep(product, cur - said) : 0, sig);
      case 'DOUBLE':
        return setTo(
          product,
          roundToStep(product, cur > 0 ? cur * 2 : defaultQty(product, getHousehold()) * 2),
          sig,
        );
      case 'ENSURE':
      default:
        return cur > 0
          ? { sig, kind: 'unchanged', product, before: cur, after: cur, at: ++seq }
          : setTo(product, defaultQty(product, getHousehold()), sig);
    }
  }

  /** The most recent change that can still be taken back. */
  function popUndoable() {
    for (let k = live.length - 1; k >= 0; k--) {
      if (live[k].undo && !live[k].undone) return live[k];
    }
    for (let k = history.length - 1; k >= 0; k--) {
      if (history[k].undo && !history[k].undone) return history[k];
    }
    return null;
  }

  /** @returns {Effect} */
  function apply(intent) {
    const sig = signature(intent);
    const base = { sig, at: ++seq };
    switch (intent.type) {
      case 'cart':
        return cartEffect(intent, sig);
      case 'navigate':
        exec.navigate(intent.screen);
        return { ...base, kind: 'navigated', screen: intent.screen };
      case 'product':
        exec.openProduct(intent.product);
        return { ...base, kind: 'openedProduct', product: intent.product };
      case 'search':
        exec.search(intent.query);
        return { ...base, kind: 'searched', query: intent.query };
      case 'language':
        exec.setLanguage(intent.lang);
        return { ...base, kind: 'language', lang: intent.lang };
      case 'unknown':
        // Said on its own ("mushrooms"), it is a search; inside a longer sentence, a slip.
        if (searchUnknown && intent.alone && intent.words.length) {
          exec.search(intent.words.join(' '));
          return { ...base, kind: 'searched', query: intent.words.join(' ') };
        }
        return { ...base, kind: 'notUnderstood', words: intent.words };
      case 'command':
      default: {
        const c = intent.command;
        if (c === 'UNDO') {
          const last = popUndoable();
          if (!last) return { ...base, kind: 'nothingToUndo' };
          last.undo?.();
          last.undone = true;
          return {
            ...base,
            kind: 'undid',
            product: last.product,
            before: last.after,
            after: last.before,
          };
        }
        if (c === 'CLEAR') {
          const lines = exec.basket().filter((l) => l.qty > 0);
          lines.forEach((l) => exec.setQty(l.product, 0));
          return {
            ...base,
            kind: 'cleared',
            count: lines.length,
            undo: lines.length
              ? () => lines.forEach((l) => exec.setQty(l.product, l.qty))
              : undefined,
          };
        }
        if (c === 'CHECKOUT') exec.checkout();
        else if (c === 'REPEAT_LAST') exec.repeatLast();
        else if (c === 'TRACK') exec.track();
        else if (c === 'CANCEL_ORDER') exec.cancelOrder();
        else if (c === 'STOP') exec.stop();
        return { ...base, kind: 'command', command: c };
      }
    }
  }

  /**
   * @param {string} transcript  the whole sentence so far
   * @param {{ final?: boolean, settled?: boolean }} [opts]
   *   final: the recogniser has finished this sentence. settled: the shopper paused.
   */
  function update(transcript, { final = false, settled = false } = {}) {
    const all = final || settled;
    transcript = afterDone(transcript);
    const words = wordsOf(transcript);
    // Until a final, every transcript is the same sentence, however it was rewritten. After one, it
    // is the same sentence only if it goes on from it (more words), or repeats it straight away.
    if (finalAt && liveWords.length) {
      const identical = words.join(' ') === liveWords.join(' ');
      const longer = words.length > liveWords.length;
      const soon = now() - finalAt < ECHO_MS;
      // Word for word the same: the phone repeating itself (it re-sends the last sentence when it
      // stops listening, seconds later). Longer: the sentence went on. A rewrite of the same length:
      // a correction if it comes straight away, else a new request that sounds alike.
      const same = identical || (sameSentence(liveWords, words) && (longer || soon));
      if (!same) commit();
    }
    liveWords = words;
    if (final) finalAt = now();
    // While talking, a half-said request ("…and 2") holds its place so the one before it counts as
    // finished; once the sentence is over, it is dropped.
    const parsed = parse(transcript, current(indexOf));
    const intents = all ? actionable(parsed) : parsed;
    if (intents.length === 1 && intents[0].type === 'unknown')
      intents[0] = { ...intents[0], alone: true };
    const ready = all ? intents : intents.slice(0, -1);
    let k = 0;
    while (k < live.length && k < ready.length && live[k].sig === signature(ready[k])) k += 1;
    // Take back what no longer matches, newest first.
    for (let j = live.length - 1; j >= k; j--) {
      if (!live[j].undone) live[j].undo?.();
      shown = shown.filter((e) => e !== live[j]);
    }
    live = live.slice(0, k);
    for (let j = k; j < ready.length; j++) {
      if (ready[j].type === 'pending') {
        live.push({ sig: 'pending', kind: 'pending', at: ++seq });
        continue;
      }
      if (!all && !EARLY(ready[j])) break; // wait for the pause
      const effect = apply(ready[j]);
      live.push(effect);
      shown.push(effect);
    }
    return snapshot(intents);
  }

  /**
   * What is left of a transcript once the words already finished with are taken off its front.
   * A recogniser that keeps going after a pause, or a text field that was not cleared, sends the
   * finished sentence again with the new one after it; only the new one is to be done.
   */
  function afterDone(transcript) {
    if (!doneWords.length) return transcript;
    const tokens = String(transcript || '')
      .trim()
      .split(/\s+/);
    const keys = tokens.map((t) => wordsOf(t).join(' '));
    let i = 0; // token index
    let k = 0; // done-word index
    while (k < doneWords.length && i < keys.length) {
      if (!keys[i]) {
        i += 1;
        continue;
      }
      // One token may hold several finished words run together ("Ladyfingerincrease").
      for (const part of keys[i].split(' ')) {
        let left = part;
        while (left && k < doneWords.length && left.startsWith(doneWords[k])) {
          left = left.slice(doneWords[k].length);
          k += 1;
        }
        if (!left) continue;
        if (k < doneWords.length) {
          // Not the finished sentence after all: a new one. Forget the old one.
          doneWords = [];
          return transcript;
        }
        // The finished words end inside this token; what follows them is new.
        const tail = tokens[i].slice(Math.max(0, tokens[i].length - left.length));
        return [tail, ...tokens.slice(i + 1)].join(' ').trim();
      }
      i += 1;
    }
    const rest = tokens.slice(i).join(' ').trim();
    if (k < doneWords.length || !rest) {
      // The finished sentence again with nothing after it, or less of it: said again, on purpose.
      doneWords = [];
      return transcript;
    }
    return rest;
  }

  /** The sentence is over: what it did becomes history (for undo), and the next starts fresh. */
  /**
   * @param {{ fresh?: boolean }} [opts] fresh: what comes next is a new transcript from scratch (the
   *   recogniser started a new run), so nothing finished will be sent again ahead of it.
   */
  function commit({ fresh = false } = {}) {
    doneWords = fresh ? [] : [...doneWords, ...liveWords];
    history = [...history, ...live.filter((e) => e.undo)].slice(-50);
    live = [];
    liveWords = [];
    finalAt = 0;
  }

  /** Undo by tapping a line on screen. */
  function undoEffect(effect) {
    if (!effect?.undo || effect.undone) return false;
    effect.undo();
    effect.undone = true;
    return true;
  }

  function snapshot(intents = []) {
    return {
      effects: shown.slice(),
      pending: actionable(intents).length - live.filter((e) => e.kind !== 'pending').length,
    };
  }

  return {
    update,
    commit,
    undoEffect,
    snapshot: () => snapshot(),
    reset: () => ((live = []), (shown = [])),
  };
}
