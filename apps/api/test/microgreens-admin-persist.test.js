import { describe, it, expect, beforeEach } from 'vitest';
import {
  adminCatalog,
  updatePack,
  updateGreen,
  updateSettings,
  resolvedPrice,
  resolveGreenImage,
  effectiveSettings,
  hydrateMicrogreensAdmin,
  _reset,
} from '../src/microgreens-admin-store.js';

/**
 * The 25 Dec 2026 fix: admin edits used to be memory-only and reset on restart. They now write
 * through to OpsRecord ('microgreensAdmin') and are rehydrated at boot. This proves the round-trip:
 * edit → simulate a restart (_reset wipes the in-memory authority) → hydrate → edits are back.
 */
describe('microgreens admin edits survive a restart', () => {
  beforeEach(() => _reset());

  it('rehydrates settings, a pack price/availability, and a green photo', () => {
    const cat = adminCatalog();
    const pack = cat.packs[0];
    const sizeKey = pack.sizes[0].key;
    const greenKey = cat.greens[0].key;

    // Owner edits, which now persist to the ops store.
    updateSettings({ leadDays: 5, capActive: 250, nonDeliveryWeekdays: [0] });
    updatePack(pack.id, { prices: { [sizeKey]: 123400 }, communities: ['c-test'] });
    updateGreen(greenKey, { image: 'https://cdn.example/leaf.jpg' });

    // Simulate a restart: the in-memory authority is wiped back to code defaults.
    _reset();
    expect(effectiveSettings().leadDays).not.toBe(5);
    expect(resolvedPrice(pack.id, sizeKey)).not.toBe(123400);
    expect(resolveGreenImage(greenKey)).toBeNull();

    // Boot hydration lays the saved edits back over the defaults.
    hydrateMicrogreensAdmin();

    expect(effectiveSettings().leadDays).toBe(5);
    expect(effectiveSettings().capActive).toBe(250);
    expect(effectiveSettings().nonDeliveryWeekdays).toEqual([0]);
    expect(resolvedPrice(pack.id, sizeKey)).toBe(123400);
    const rehydrated = adminCatalog().packs.find((p) => p.id === pack.id);
    expect(rehydrated.communities).toEqual(['c-test']);
    expect(resolveGreenImage(greenKey)).toBe('https://cdn.example/leaf.jpg');
  });

  it('a cleared green photo stays cleared after a restart', async () => {
    const greenKey = adminCatalog().greens[0].key;
    updateGreen(greenKey, { image: 'https://cdn.example/leaf.jpg' });
    updateGreen(greenKey, {}); // clear it — removeOps drops the ops record asynchronously
    await new Promise((r) => setTimeout(r, 0)); // let that settle (a real restart is far later)
    _reset();
    hydrateMicrogreensAdmin();
    expect(resolveGreenImage(greenKey)).toBeNull();
  });
});
