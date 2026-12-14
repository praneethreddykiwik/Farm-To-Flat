import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { keyboardLift } from '../lib/keyboardLift';

/**
 * On Android the sign-in screens did not move for the keyboard at all: the consent ticks and
 * "Send code" (and "Verify" on the code screen) sat under it (15 Dec 2026).
 */
describe('keyboardLift', () => {
  it('lifts nothing while the keyboard is closed, on either platform', () => {
    expect(keyboardLift({ kb: 0, insetBottom: 34, os: 'ios' })).toBe(0);
    expect(keyboardLift({ kb: 0, insetBottom: 24, os: 'android' })).toBe(0);
  });

  it('on Android lifts by the whole reported height — the case that hid "Send code"', () => {
    expect(keyboardLift({ kb: 280, insetBottom: 24, os: 'android' })).toBe(292);
  });

  it('on iOS takes off the home-indicator strip the screen already keeps clear', () => {
    expect(keyboardLift({ kb: 336, insetBottom: 34, os: 'ios' })).toBe(314);
  });

  it('never goes negative', () => {
    expect(keyboardLift({ kb: 10, insetBottom: 34, os: 'ios' })).toBe(12);
  });
});

describe('the sign-in screens use it on both platforms', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

  it.each(['app/(auth)/phone.js', 'app/(auth)/otp.js'])('%s', (p) => {
    const src = read(p);
    expect(src).toMatch(/keyboardLift\(\{ kb, insetBottom: insets\.bottom, os: Platform\.OS \}\)/);
    expect(src).not.toMatch(/Platform\.OS === 'ios' && kb > 0/);
  });

  it('the keyboard height starts from a keyboard that is already up (number → code screen)', () => {
    const src = read('src/hooks/useKeyboardHeight.js');
    expect(src).toMatch(
      /Keyboard\.isVisible\(\) \? \(Keyboard\.metrics\(\)\?\.height \?\? 0\) : 0/,
    );
  });
});
