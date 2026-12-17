import { useEffect, useState } from 'react';
import { loadUpdates } from '../lib/updatesModule';
import { kv } from '../lib/kv';
import { runFirstLaunchUpdate, shouldGate } from '../lib/firstLaunchUpdate';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Keep the splash up on the very first launch after an install while the latest over-the-air update
 * is fetched and applied, so a fresh install opens on the current version. Rules and reasons:
 * lib/firstLaunchUpdate.js. Mounted once, in the root layout.
 *
 * @returns {boolean} whether the gate is still running (hold `ready` until it is false).
 */
export function useFirstLaunchUpdate() {
  const updates = loadUpdates();
  // Decided synchronously so only a genuine first embedded launch ever waits; every other launch
  // starts `false` and nothing is held back. Never in development (reloadAsync refuses there).
  const [pending, setPending] = useState(() => !__DEV__ && shouldGate({ updates, kv }));

  useEffect(() => {
    if (!pending) return undefined;
    let alive = true;
    runFirstLaunchUpdate({ updates, kv, delay }).finally(() => {
      // If an update was applied, reloadAsync has already restarted the app and this never runs;
      // otherwise release the gate so the app carries on with the built-in version.
      if (alive) setPending(false);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return pending;
}
