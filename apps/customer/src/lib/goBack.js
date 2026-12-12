/**
 * Back that always goes somewhere.
 *
 * A screen opened straight from a notification, a Dynamic Island card or a shared link has
 * nothing behind it, so a plain router.back() does nothing and the screen becomes a dead end.
 * Then we go to `fallback` instead (home, unless the screen names a better parent).
 *
 * @param {{ canGoBack: () => boolean, back: () => void, replace: (href: any) => void }} router
 * @param {string} [fallback]
 */
export function goBack(router, fallback = '/(tabs)') {
  if (router.canGoBack()) router.back();
  else router.replace(/** @type {any} */ (fallback));
}
