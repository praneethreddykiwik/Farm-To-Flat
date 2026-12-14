import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decideFirstRunIntro } from '../lib/firstRunIntro';

// The owner saw the introduction on the second launch of a fresh install, not the first
// (15 Dec 2026). The store builds' built-in code is older; the second launch runs the downloaded
// update, which found no "seen" mark and showed it late.

const builtIn = { isEnabled: true, isEmbeddedLaunch: true };
const downloaded = { isEnabled: true, isEmbeddedLaunch: false };

describe('first-launch introduction', () => {
  it('shows on a fresh install: the first launch runs the code built into the app', () => {
    expect(decideFirstRunIntro({ seen: false, updates: builtIn })).toEqual({
      show: true,
      markSeen: false,
    });
  });

  it('does not show late, on the launch that switches to a downloaded update', () => {
    // The phone was opened before on older code that never set the mark.
    expect(decideFirstRunIntro({ seen: false, updates: downloaded })).toEqual({
      show: false,
      markSeen: true, // so it stays decided on every launch after
    });
  });

  it('never shows twice', () => {
    expect(decideFirstRunIntro({ seen: true, updates: builtIn }).show).toBe(false);
    expect(decideFirstRunIntro({ seen: true, updates: downloaded }).show).toBe(false);
  });

  it('shows where updates are off and the mark is missing', () => {
    expect(decideFirstRunIntro({ seen: false, updates: null }).show).toBe(true);
    expect(decideFirstRunIntro({ seen: false, updates: { isEnabled: false } }).show).toBe(true);
  });

  it('shows on a development build, whose code comes from the computer, not the app', () => {
    // Found on the simulator: a dev client reports that code as not built-in, and the first
    // version of this rule then skipped the introduction on a fresh install.
    expect(decideFirstRunIntro({ seen: false, updates: downloaded, dev: true })).toEqual({
      show: true,
      markSeen: false,
    });
  });

  it('a fresh install of an older build, then the update: once on the old code, never on the new', () => {
    // Launch 1: the old built-in code. (The Play build has no introduction; iOS build 7's older
    // one sets the same mark when Get started is pressed.) Launch 2: the downloaded update.
    const launch2NoMark = decideFirstRunIntro({ seen: false, updates: downloaded });
    const launch2Marked = decideFirstRunIntro({ seen: true, updates: downloaded });
    expect(launch2NoMark.show).toBe(false);
    expect(launch2Marked.show).toBe(false);
  });

  it('the opening reads the rule once, before anything is drawn', () => {
    const src = readFileSync(new URL('../components/BrandIntro.js', import.meta.url), 'utf8');
    expect(src).toMatch(/useState\(isFirstRun\)/);
    expect(src).toMatch(/seen: readSeen\(\),\s+updates: loadUpdates\(\),\s+dev: __DEV__,/);
    expect(src).toMatch(/const SEEN_KEY = 'ui\.introSeen\.v1'/); // existing phones keep their mark
  });
});
