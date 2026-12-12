import { describe, expect, it, vi } from 'vitest';
import { goBack } from '../lib/goBack';

const mk = (can) => ({ canGoBack: () => can, back: vi.fn(), replace: vi.fn() });

describe('goBack', () => {
  it('goes back when there is a screen behind', () => {
    const r = mk(true);
    goBack(r, '/profile');
    expect(r.back).toHaveBeenCalledTimes(1);
    expect(r.replace).not.toHaveBeenCalled();
  });
  it('goes home when opened with nothing behind (notification, island card, link)', () => {
    const r = mk(false);
    goBack(r);
    expect(r.back).not.toHaveBeenCalled();
    expect(r.replace).toHaveBeenCalledWith('/(tabs)');
  });
  it('uses the named parent when given', () => {
    const r = mk(false);
    goBack(r, '/support');
    expect(r.replace).toHaveBeenCalledWith('/support');
  });
});
