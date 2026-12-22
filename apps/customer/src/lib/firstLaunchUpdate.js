/**
 * First-launch update gate (18 Dec 2026).
 *
 * expo-updates shows the JS baked into the store build on launch and only switches to a downloaded
 * over-the-air update on the NEXT restart (fallbackToCacheTimeout is 0, so a launch never waits).
 * So a fresh install shows an older version, and the update only appears the SECOND time the app is
 * opened — "I install it and I'm on the oldest version; open it again and it updates."
 *
 * This runs ONCE, on the first launch that is still on the embedded bundle: it waits briefly (under
 * the splash) for the latest update, applies it, and restarts into it — so a fresh install lands on
 * the current version straight away. Every later launch is untouched and starts instantly; updates
 * that land while the app is in use are still handled by watchAppUpdates (lib/appUpdates.js).
 *
 * The flag is written BEFORE the check, so a hang or crash here can never make a later launch block
 * again — at most one launch ever waits. A phone that is offline on that one launch keeps the
 * built-in version and gets the update in-session once it is back online.
 *
 * Because the gate itself ships inside the embedded bundle, it only starts working from the next
 * store/TestFlight build onwards — a change we push over the air cannot add it to an older build.
 *
 * Pure but for the injected deps, so the decision can be tested without a device.
 */

export const FIRST_LAUNCH_GATE_KEY = 'updates.firstLaunchGate.v1';

/**
 * Should this launch wait for an update? Only a genuine first launch, still on the embedded bundle,
 * that has not waited before.
 *
 * @param {{ updates: any, kv: { getString: (k: string) => string|null } }} deps
 */
export function shouldGate({ updates, kv }) {
  if (!updates?.isEnabled || !updates.isEmbeddedLaunch) return false;
  if (typeof updates.checkForUpdateAsync !== 'function') return false;
  return !kv.getString(FIRST_LAUNCH_GATE_KEY);
}

/**
 * Run the gate. Resolves once the app can carry on; when an update is applied the app restarts and
 * this never resolves on the old bundle.
 *
 * @param {{
 *   updates: any,
 *   kv: { getString: (k: string) => string|null, setString: (k: string, v: string) => void },
 *   delay: (ms: number) => Promise<void>,
 *   clock?: () => number,
 *   timeoutMs?: number,
 * }} deps
 * @returns {Promise<'skip'|'applied'|'none'|'timeout'|'error'>}
 */
export async function runFirstLaunchUpdate({ updates, kv, delay, clock = Date.now, timeoutMs = 8000 }) {
  if (!shouldGate({ updates, kv })) return 'skip';
  // Mark it done up front: whatever happens below, no later launch should ever block again.
  kv.setString(FIRST_LAUNCH_GATE_KEY, String(clock()));
  const TIMEOUT = Symbol('timeout');
  const race = (p) => Promise.race([Promise.resolve(p), delay(timeoutMs).then(() => TIMEOUT)]);
  try {
    const found = await race(updates.checkForUpdateAsync());
    if (found === TIMEOUT) return 'timeout';
    if (!found?.isAvailable) return 'none';
    const got = await race(updates.fetchUpdateAsync());
    if (got === TIMEOUT) return 'timeout';
    if (!got?.isNew) return 'none';
    await updates.reloadAsync(); // applies the update; the app restarts into it
    return 'applied';
  } catch {
    // Offline, a slow server, or a refused reload: carry on with the built-in version.
    return 'error';
  }
}
