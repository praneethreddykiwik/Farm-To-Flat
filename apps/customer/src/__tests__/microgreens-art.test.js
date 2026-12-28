/**
 * Every microgreen draws as itself (28 Dec 2026).
 *
 * The client said the module "doesn't look good enough"; part of the fix is that each green now has
 * its own cotyledon silhouette instead of nine greens sharing one sprout shape. This guards that:
 *   - every green the catalogue ships has a GREEN_ART entry (no silent fall-back to the plain sprout),
 *   - every entry names an archetype the renderer actually knows (ART_ARCHETYPES / LEAF_SPEC).
 *
 * The SVG renderer and the brand-mark components are JSX in .js files, which Vite's import-analysis
 * can't load in a test, so the archetype names live in greenArt.js (plain data) and are imported
 * here; the components themselves are covered by lint + typecheck.
 */
import { describe, expect, it } from 'vitest';
import { GREEN_ART, ART_ARCHETYPES } from '../features/microgreens/greenArt.js';

// Every green key the MicroVibe packs reference (apps/api/src/data/microgreens-packs.js).
const CATALOGUE_GREENS = [
  'broccoli',
  'sunflower',
  'fenugreek',
  'mustard',
  'white-radish',
  'red-radish',
  'coriander',
  'green-amaranth',
  'red-amaranth',
];

describe('microgreens art', () => {
  it('gives every catalogue green its own art entry (no silent sprout fallback)', () => {
    const missing = CATALOGUE_GREENS.filter((k) => !GREEN_ART[k]);
    expect(missing).toEqual([]);
  });

  it('maps every art entry to a known leaf archetype', () => {
    const unknown = Object.entries(GREEN_ART)
      .filter(([, a]) => !a.type || !ART_ARCHETYPES.includes(a.type))
      .map(([k, a]) => `${k} → ${a.type}`);
    expect(unknown).toEqual([]);
  });

  it('gives most catalogue greens a distinct silhouette (not all one shape)', () => {
    const shapes = new Set(CATALOGUE_GREENS.map((k) => GREEN_ART[k].type));
    expect(shapes.size).toBeGreaterThanOrEqual(5);
  });
});
