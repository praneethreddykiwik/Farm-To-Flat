/**
 * The native side of the general Dynamic Island card, or a stand-in that does nothing: Android,
 * Expo Go, tests, and every iPhone build made before the card existed (an over-the-air update
 * reaches those too, so nothing here may assume the module is there). Rules: lib/islandCard.js.
 */
import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import {
  ISLAND_PUSH,
  cardKey,
  cleanAnswers,
  decideCards,
  normaliseCard,
  pruneSaved,
} from './islandCard';
import { shortId } from './ids';
import { KV_KEYS, kv } from './kv';

const Native = Platform.OS === 'ios' ? requireOptionalNativeModule('IslandCard') : null;

const quiet = async (fn, fallback) => {
  if (!Native) return fallback;
  try {
    return await fn();
  } catch {
    return fallback; // a card is a convenience, never a crash
  }
};

/** Cards this phone put up: `kind|id` → { token, sig, endsAtMs }. Links and answers are checked against it. */
export const savedCards = () => kv.getJSON(KV_KEYS.islandCards) || {};
const saveCards = (all) => {
  const kept = pruneSaved(all, Date.now());
  if (Object.keys(kept).length) kv.setJSON(KV_KEYS.islandCards, kept);
  else kv.remove(KV_KEYS.islandCards);
};

export const islandCard = {
  /** This build has the card at all (false on Android and on older iPhone builds). */
  available: () => !!Native,
  supported() {
    try {
      return !!Native?.isSupported();
    } catch {
      return false;
    }
  },
  canSchedule() {
    try {
      return !!Native?.canSchedule();
    } catch {
      return false;
    }
  },
  /** @returns {Promise<any[]>} every card iOS holds: { kind, id, sig, state, endsAtMs, answered? } */
  list: () => quiet(() => Native.list(), []),

  /**
   * Put a card up now, or at `card.startAtMs` when `atItsTime` (iOS 26+). Replaces an earlier card
   * with the same kind and id. @returns {Promise<string|null>} null when it was not put up
   */
  async start(card, { atItsTime = false } = {}) {
    if (!Native) return null;
    const content = normaliseCard(card);
    if (!content) return null;
    const token = shortId(24);
    const key = cardKey(content);
    const before = savedCards();
    // Saved first: a button can be pressed the moment the card is up.
    saveCards({ ...before, [key]: { token, sig: content.sig, endsAtMs: content.endsAtMs } });
    const id = await quiet(
      () =>
        Native.start(
          { ...content, token },
          {
            startAtMs: atItsTime ? Number(card.startAtMs) : null,
            alertTitle: card.alertTitle || null,
            alertBody: card.alertBody || null,
            relevance: Number(card.relevance) || 50,
            push: ISLAND_PUSH,
          },
        ),
      null,
    );
    if (!id) saveCards(before);
    return id;
  },

  /** New words on a card that is up. Keeps its token. @returns {Promise<boolean>} */
  async update(card, { alert = false } = {}) {
    if (!Native) return false;
    const content = normaliseCard(card);
    const mine = content && savedCards()[cardKey(content)];
    if (!mine) return false;
    const ok = await quiet(() => Native.update({ ...content, token: mine.token }, alert), false);
    if (ok)
      saveCards({
        ...savedCards(),
        [cardKey(content)]: { ...mine, sig: content.sig, endsAtMs: content.endsAtMs },
      });
    return ok;
  },

  /** Take one card down, or every card of a kind when `id` is left out. */
  async end(kind, id = null) {
    if (!Native) return;
    await quiet(() => Native.end(kind, id), undefined);
    const all = savedCards();
    for (const k of Object.keys(all))
      if (id == null ? k.startsWith(`${kind}|`) : k === cardKey({ kind, id })) delete all[k];
    saveCards(all);
  },

  async endAll() {
    if (!Native) return;
    await quiet(() => Native.endAll(), undefined);
    saveCards({});
  },

  /** Cards of a kind still waiting for their time go; one that is on screen stays. */
  async endWaiting(kind) {
    if (!Native) return;
    for (const l of await islandCard.list())
      if (l.kind === kind && l.state === 'pending') await islandCard.end(kind, l.id);
  },

  /** @returns {Promise<any[]>} answers pressed since the last call: { kind, id, value, token, at } */
  takeAnswers: () => quiet(() => Native.takeAnswers(), []),

  /**
   * Push tokens for cards, as Apple hands them out (only when ISLAND_PUSH is on). Nothing uses
   * them yet. @returns {() => void} stop listening
   */
  onPushToken(fn) {
    try {
      const sub = Native?.addListener?.('onPushToken', fn);
      return () => sub?.remove?.();
    } catch {
      return () => {};
    }
  },
};

/** One syncing at a time: two running together could each put the same card up. */
/** @type {Promise<any>} */
let chain = Promise.resolve();

/**
 * Make the cards of one kind that are waiting for their time match `wanted`, and say which of the
 * wanted ones a card now answers for.
 *
 * @param {string} kind
 * @param {any[]} wanted  cards (each with startAtMs), soonest first; [] takes waiting ones down
 * @param {{ done?: string[], now?: number }} [opts]  done: ids that are settled and get no card
 * @returns {Promise<Set<string>>} ids a card answers for
 */
export function syncScheduledCards(kind, wanted, { done = [], now = Date.now() } = {}) {
  // No module: not a single native call.
  if (!Native) return Promise.resolve(new Set());
  const run = async () => {
    const supported = islandCard.supported();
    const live = (await islandCard.list()).filter((l) => l.kind === kind);
    if (!supported && !live.length) return new Set();
    const cards = (supported && islandCard.canSchedule() ? wanted : [])
      .map((c) => {
        const content = normaliseCard(c);
        return content ? { ...c, ...content } : null;
      })
      .filter(Boolean);
    const what = decideCards({ wanted: cards, live, done, now });
    for (const id of what.end) await islandCard.end(kind, id);
    const covered = new Set(what.covered);
    for (const card of what.start) {
      const id = await islandCard.start(card, { atItsTime: true });
      // iOS said no (its own limit, or Live Activities just switched off): this one and the ones
      // after it are not covered, and the caller falls back to a notification.
      if (!id) break;
      covered.add(card.id);
    }
    return covered;
  };
  const next = chain.then(run, run).catch(() => new Set());
  chain = next;
  return next;
}

/** Answers pressed on cards, kept until they are acted on (survives a failed save). */
export function waitingAnswers(now = Date.now()) {
  return cleanAnswers(kv.getJSON(KV_KEYS.islandAnswers) || [], now);
}
export function saveWaitingAnswers(list) {
  if (list?.length) kv.setJSON(KV_KEYS.islandAnswers, list);
  else kv.remove(KV_KEYS.islandAnswers);
}
