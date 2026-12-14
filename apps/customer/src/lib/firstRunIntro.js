/**
 * Whether this launch should show the first-launch introduction (language → story → clock).
 *
 * The owner saw it on the SECOND launch of a fresh install, not the first (15 Dec 2026). Cause: the
 * store builds carry an older copy of the app's code inside them. The Play build (versionCode 4,
 * 5 Nov) predates the introduction altogether, and iOS build 7 (8 Dec) has the older plain one. On
 * a fresh install the FIRST launch runs that built-in copy — no new introduction — while the newer
 * code downloads in the background; the SECOND launch switches to the downloaded code, finds the
 * "seen" mark missing, and shows it then, often to someone who has already signed in.
 *
 * Nothing sent over the air can change what a store build shows on its first launch; that needs a
 * new store build (with this code in it). What this does decide is the rule from now on:
 *
 *  - Seen before on this phone → no.
 *  - The app is running a DOWNLOADED update and the mark is missing → no, and mark it seen. A fresh
 *    install's first launch always runs the built-in code (updates are switched on at the next
 *    launch: fallbackToCacheTimeout is 0), so a downloaded update with no mark means this phone has
 *    already been opened before, on older code. Showing it now would be the late introduction.
 *  - Otherwise (the built-in code, or updates are off) → yes: this is the first launch.
 *
 * A development build (`dev`) loads its code from the computer, which expo-updates also reports as
 * "not built-in"; there the download rule does not apply, or a fresh install would never see it.
 *
 * @param {{
 *   seen: boolean,
 *   updates?: { isEnabled?: boolean, isEmbeddedLaunch?: boolean } | null,
 *   dev?: boolean,
 * }} s
 * @returns {{ show: boolean, markSeen: boolean }}
 */
export function decideFirstRunIntro({ seen, updates, dev = false }) {
  if (seen) return { show: false, markSeen: false };
  const fromDownload = !dev && !!updates?.isEnabled && updates.isEmbeddedLaunch === false;
  if (fromDownload) return { show: false, markSeen: true };
  return { show: true, markSeen: false };
}
