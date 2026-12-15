/**
 * The real photo-search model, loaded on THIS machine, must name our own catalogue photos.
 *
 * 15 Dec 2026: the first int8 build was right on a Mac but answered "potato" or "garlic" for every
 * photo on x86 servers without VNNI, because its 8-bit maths hit a saturating instruction there
 * (rebuilt with ml/lens/scripts/build_nbits.py). CI runs on x86, so this test is the check that the model's maths holds on such a machine.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  SELF_CHECK,
  _resetLensModel,
  getLensModel,
  lensModelStatus,
} from '../src/lib/lens-model.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'models', 'lens');

describe('photo-search model on this processor', () => {
  afterAll(() => _resetLensModel());

  it('loads and passes its self-check (names every check photo)', async () => {
    _resetLensModel();
    const m = await getLensModel();
    expect(lensModelStatus()).toEqual({ state: 'ready', error: '' });
    expect(m).toBeTruthy();
  }, 60_000);

  it('checks photos of different colours, each a class the model knows', () => {
    const gate = JSON.parse(readFileSync(join(DIR, 'gate.json'), 'utf8'));
    expect(SELF_CHECK.length).toBeGreaterThanOrEqual(5);
    for (const key of SELF_CHECK) {
      expect(gate.keys).toContain(key);
      expect(readFileSync(join(DIR, 'selfcheck', `${key}.jpg`)).length).toBeGreaterThan(1000);
    }
  });
});
