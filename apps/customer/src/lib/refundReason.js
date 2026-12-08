/**
 * The staff app's "how was it put right, and why" sheet (Rapture7 Build List row 5) — the rule
 * that keeps Save off until the answer is complete, the same one the server applies.
 * @param {{ outcome?: string, reason?: string, note?: string, items?: string }} answer
 * @param {{ key: string, label: string, noteRequired?: boolean }[]} reasons
 * @returns {string|null} what is missing, in plain words, or null
 */
export function sheetProblem({ outcome, reason, note, items }, reasons) {
  if (!outcome) return 'Say how it was put right.';
  if (outcome === 'NONE') return null;
  const opt = (reasons || []).find((r) => r.key === reason);
  if (!opt) return 'Pick a reason.';
  if (opt.noteRequired && String(note || '').trim().length < 3) return 'Add a short note.';
  if (outcome === 'REPLACEMENT' && !String(items || '').trim())
    return 'Say which items are replaced.';
  return null;
}
