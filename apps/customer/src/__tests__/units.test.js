/** One table for how a price's unit is written, on the shelf, in the basket and when adding items. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UNIT_SUFFIX, unitSuffix } from '../lib/units';

// apps/api/src/routes/admin/products.js — the only units a product can be given.
const SERVER_UNITS = ['KG', 'BUNCH', 'PIECE', 'DOZEN', 'PACK'];

describe('unit after a price', () => {
  it('has a suffix for every unit the server sells in', () => {
    for (const u of SERVER_UNITS) expect(unitSuffix(u), u).toMatch(/^\/[a-z]+$/);
    expect(Object.keys(UNIT_SUFFIX).sort()).toEqual([...SERVER_UNITS].sort());
  });

  it('reads the way the shelf always has', () => {
    expect(unitSuffix('KG')).toBe('/kg');
    expect(unitSuffix('PIECE')).toBe('/pc');
    expect(unitSuffix('DOZEN')).toBe('/dozen');
    expect(unitSuffix('PACK')).toBe('/pack');
    expect(unitSuffix('BUNCH')).toBe('/bunch');
  });

  it('is empty, never the raw code or "undefined", for a unit it does not know', () => {
    expect(unitSuffix('CRATE')).toBe('');
    expect(unitSuffix(undefined)).toBe('');
    expect(unitSuffix(null)).toBe('');
  });

  it('is the one the shelf, the basket and the add-items sheet all use', () => {
    for (const f of [
      '../components/ProductCard.js',
      '../components/AddItemsSheet.js',
      '../../app/cart.js',
    ]) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src, f).toMatch(/unitSuffix\(/);
      expect(src, f).not.toMatch(/const UNIT_SUFFIX\s*=/);
      expect(src, f).not.toMatch(/unit\.toLowerCase\(\)/);
    }
  });
});
