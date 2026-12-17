import { describe, it, expect, vi } from 'vitest';
import {
  shouldGate,
  runFirstLaunchUpdate,
  FIRST_LAUNCH_GATE_KEY,
} from '../lib/firstLaunchUpdate';

const makeKv = (init = {}) => {
  const m = new Map(Object.entries(init));
  return {
    getString: (k) => (m.has(k) ? m.get(k) : null),
    setString: (k, v) => m.set(k, v),
    map: m,
  };
};

// Default: the real promise always wins the race (the timeout never fires).
const noTimeout = () => new Promise(() => {});
// Fires immediately: used to simulate a hang that hits the timeout.
const instant = () => Promise.resolve();

const makeUpdates = (over = {}) => ({
  isEnabled: true,
  isEmbeddedLaunch: true,
  checkForUpdateAsync: async () => ({ isAvailable: false }),
  fetchUpdateAsync: async () => ({ isNew: false }),
  reloadAsync: async () => {},
  ...over,
});

describe('shouldGate', () => {
  it('waits on a fresh first launch still on the embedded bundle', () => {
    expect(shouldGate({ updates: makeUpdates(), kv: makeKv() })).toBe(true);
  });

  it('does not wait when updates are disabled or missing', () => {
    expect(shouldGate({ updates: null, kv: makeKv() })).toBe(false);
    expect(shouldGate({ updates: makeUpdates({ isEnabled: false }), kv: makeKv() })).toBe(false);
  });

  it('does not wait once running a downloaded update', () => {
    expect(shouldGate({ updates: makeUpdates({ isEmbeddedLaunch: false }), kv: makeKv() })).toBe(
      false,
    );
  });

  it('does not wait a second time (flag already set)', () => {
    const kv = makeKv({ [FIRST_LAUNCH_GATE_KEY]: '123' });
    expect(shouldGate({ updates: makeUpdates(), kv })).toBe(false);
  });
});

describe('runFirstLaunchUpdate', () => {
  it('skips and leaves no flag when it should not gate', async () => {
    const kv = makeKv();
    const r = await runFirstLaunchUpdate({
      updates: makeUpdates({ isEmbeddedLaunch: false }),
      kv,
      delay: noTimeout,
    });
    expect(r).toBe('skip');
    expect(kv.getString(FIRST_LAUNCH_GATE_KEY)).toBeNull();
  });

  it('marks the flag up front so no later launch blocks again', async () => {
    const kv = makeKv();
    await runFirstLaunchUpdate({ updates: makeUpdates(), kv, delay: noTimeout });
    expect(kv.getString(FIRST_LAUNCH_GATE_KEY)).not.toBeNull();
  });

  it('returns none when there is no newer update', async () => {
    const r = await runFirstLaunchUpdate({ updates: makeUpdates(), kv: makeKv(), delay: noTimeout });
    expect(r).toBe('none');
  });

  it('fetches and applies a newer update, restarting into it', async () => {
    const reloadAsync = vi.fn(async () => {});
    const updates = makeUpdates({
      checkForUpdateAsync: async () => ({ isAvailable: true }),
      fetchUpdateAsync: async () => ({ isNew: true }),
      reloadAsync,
    });
    const r = await runFirstLaunchUpdate({ updates, kv: makeKv(), delay: noTimeout });
    expect(r).toBe('applied');
    expect(reloadAsync).toHaveBeenCalledOnce();
  });

  it('does not reload when the fetched update is not actually new', async () => {
    const reloadAsync = vi.fn(async () => {});
    const updates = makeUpdates({
      checkForUpdateAsync: async () => ({ isAvailable: true }),
      fetchUpdateAsync: async () => ({ isNew: false }),
      reloadAsync,
    });
    const r = await runFirstLaunchUpdate({ updates, kv: makeKv(), delay: noTimeout });
    expect(r).toBe('none');
    expect(reloadAsync).not.toHaveBeenCalled();
  });

  it('gives up on a slow check (timeout) without blocking forever', async () => {
    const updates = makeUpdates({ checkForUpdateAsync: () => new Promise(() => {}) });
    const r = await runFirstLaunchUpdate({ updates, kv: makeKv(), delay: instant });
    expect(r).toBe('timeout');
  });

  it('carries on with the built-in version when the check throws (offline)', async () => {
    const updates = makeUpdates({
      checkForUpdateAsync: async () => {
        throw new Error('offline');
      },
    });
    const r = await runFirstLaunchUpdate({ updates, kv: makeKv(), delay: noTimeout });
    expect(r).toBe('error');
  });
});
