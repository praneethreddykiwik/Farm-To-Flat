/**
 * Grower view helpers (pure): pack filtering (R22), the owner-blocked gaps marked honestly
 * (R18 grams per green, R19 Ultimate rotation), and the two R23 deadlines with their overdue flag.
 */
import { describe, expect, it } from 'vitest';
import {
  packIdsFor,
  filterByPacks,
  growerPacks,
  packGreens,
  withGreens,
  sowDeadline,
  harvestDeadline,
  SOW_DEADLINE,
  HARVEST_DEADLINE,
} from '../src/lib/grower-view.js';
import { istInstantMs } from '../src/lib/dates.js';

describe('pack assignment (R22)', () => {
  it('null / empty packs = every pack', () => {
    expect(packIdsFor({})).toBeNull();
    expect(packIdsFor({ packs: null })).toBeNull();
    expect(packIdsFor({ packs: [] })).toBeNull();
  });

  it('a known subset becomes a Set; unknown ids are dropped (a stale id cannot hide every pack)', () => {
    const set = packIdsFor({ packs: ['daily-wellness', 'nope'] });
    expect(set.has('daily-wellness')).toBe(true);
    expect(set.has('nope')).toBe(false);
    expect(packIdsFor({ packs: ['nope-only'] })).toBeNull(); // all-unknown → treat as all packs
  });

  it('filters rows by pack, and keeps everything when unrestricted', () => {
    const rows = [{ packId: 'daily-wellness' }, { packId: 'immunity-antioxidant' }];
    expect(filterByPacks(rows, null)).toHaveLength(2);
    expect(filterByPacks(rows, new Set(['daily-wellness']))).toEqual([{ packId: 'daily-wellness' }]);
  });

  it('growerPacks lists only the assigned packs', () => {
    expect(growerPacks({ packs: ['daily-wellness'] })).toEqual([
      { id: 'daily-wellness', name: expect.any(String) },
    ]);
    expect(growerPacks({}).length).toBeGreaterThan(1);
  });
});

describe('owner-blocked gaps (R18 grams, R19 rotation)', () => {
  it('a normal pack: greens listed, grams-per-green not available, not rotating', () => {
    const g = packGreens('daily-wellness');
    expect(g.greens.length).toBeGreaterThan(0);
    expect(g.greens[0]).toHaveProperty('name');
    expect(g.gramsPerGreen).toBeNull();
    expect(g.gramsPerGreenAvailable).toBe(false);
    expect(g.rotating).toBe(false);
    expect(g.rotationConfigured).toBeNull();
  });

  it('the Ultimate box is the rotating one, and its weekly mix is not configured', () => {
    const g = packGreens('ultimate-wellness');
    expect(g.rotating).toBe(true);
    expect(g.rotationConfigured).toBe(false); // R19 — never invented
  });

  it('withGreens merges the gap flags onto a row', () => {
    const row = withGreens({ packId: 'ultimate-wellness', boxId: 'b1' });
    expect(row.boxId).toBe('b1');
    expect(row.rotating).toBe(true);
    expect(row.gramsPerGreenAvailable).toBe(false);
  });
});

describe('deadlines (R23)', () => {
  const day = '2027-01-20';

  it('sow by 12 noon on the sowing day', () => {
    const noon = istInstantMs(day, SOW_DEADLINE);
    expect(sowDeadline(day, noon - 60_000)).toMatchObject({ deadline: '12:00', overdue: false });
    expect(sowDeadline(day, noon + 60_000)).toMatchObject({ deadline: '12:00', overdue: true });
  });

  it('harvest by 9 PM the evening BEFORE the delivery day', () => {
    const eve = '2027-01-19';
    const nine = istInstantMs(eve, HARVEST_DEADLINE);
    const before = harvestDeadline(day, nine - 60_000);
    expect(before).toMatchObject({ deadline: '21:00', dueDate: eve, overdue: false });
    expect(harvestDeadline(day, nine + 60_000).overdue).toBe(true);
  });
});
