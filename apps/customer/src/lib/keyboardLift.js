/**
 * How far a sign-in screen's content must rise so its bottom button clears the keyboard.
 *
 * It used to be iOS only. Android was left to `softwareKeyboardLayoutMode: "pan"`, which moves the
 * window only far enough to show the FOCUSED field — the number field near the top was already in
 * view, so nothing moved and the consent ticks and "Send code" (and "Verify" on the code screen)
 * stayed under the keyboard (15 Dec 2026).
 *
 * The two platforms report the height differently. iOS gives the keyboard's full height, which
 * includes the home-indicator strip the screen already keeps clear (the bottom safe-area inset),
 * so that part is taken off. Android reports the height above the navigation bar, and the screen's
 * bottom inset is that same bar, so the reported height is already the overlap.
 *
 * @param {{ kb: number, insetBottom: number, os: string, gap?: number }} p
 * @returns {number}
 */
export function keyboardLift({ kb, insetBottom, os, gap = 12 }) {
  if (!(kb > 0)) return 0;
  const overlap = os === 'ios' ? kb - (insetBottom || 0) : kb;
  return Math.max(0, overlap) + gap;
}
