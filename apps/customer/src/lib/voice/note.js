/**
 * Which one-line note the voice panel shows under the words ("Basket cleared", "Opening your
 * orders"). A note belongs to the sentence that did it: it used to stay under every later sentence
 * until another note replaced it (11 Dec 2026). It shows only while it is the newest thing done AND
 * the words on screen are still that sentence (the same words, or more of them).
 */

/** Words compared loosely: case, punctuation and spacing aside. */
export const looseWords = (x) =>
  String(x || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/**
 * @param {{ kind: string, at: number }[]} effects   everything shown, any order
 * @param {string} heard                             the words on screen now
 * @param {Set<string>} noteKinds                    the effect kinds that are notes
 * @param {Map<number, string>} seen                 kept by the caller between renders: the words
 *                                                   on screen when each note first showed
 * @returns the note effect to show, or null
 */
export function noteToShow(effects, heard, noteKinds, seen) {
  const newest = effects.reduce((m, e) => (m && m.at > e.at ? m : e), null);
  if (!newest || !noteKinds.has(newest.kind)) return null;
  if (!seen.has(newest.at)) seen.set(newest.at, heard);
  const from = looseWords(seen.get(newest.at));
  return looseWords(heard).startsWith(from) ? newest : null;
}
