/**
 * Per-green art spec for {@link MicrogreenArt}: the seedling silhouette (`type`) and a stem/leaf
 * colour fallback for the rare case a green arrives without its `illus` palette. The live colours
 * come from the API (`greenCard.illus`); these mirror apps/api/src/data/microgreens-packs.js so a
 * tile still draws correctly offline / in the mock.
 *
 * `type` picks the cotyledon silhouette so each green reads as the real plant, per the story-card
 * [LOOK] descriptors:
 *   heart     — broad heart-shaped cotyledons with a notch (broccoli, the radishes)
 *   notched   — smaller notched leaves (pak choi, turnip, mustard)
 *   oblong    — small rounded oblong leaves (fenugreek)
 *   lance     — narrow lance-shaped leaves (beetroot, amaranths)
 *   paddle    — broad paddle leaves carrying the seed hull (sunflower)
 *   pea       — rounded paired leaflets with a curling tendril (pea shoots)
 *   ruffle    — a fuller, extra-leaflet crown (kale)
 *   coriander — fine, feathery, many-fingered fronds (coriander)
 *   sprout    — the default slender forked cotyledons
 */
/**
 * The cotyledon archetypes {@link MicrogreenArt}'s renderer knows (its LEAF_SPEC keys). Every
 * GREEN_ART `type` must be one of these, or the green silently falls back to the plain sprout.
 * Kept here (plain data, no JSX) so a test can import it without pulling in the SVG renderer.
 */
export const ART_ARCHETYPES = [
  'sprout',
  'heart',
  'notched',
  'oblong',
  'lance',
  'paddle',
  'pea',
  'ruffle',
  'coriander',
];

export const GREEN_ART = {
  broccoli: { type: 'heart', stem: '#CDE8A8', leaf: '#4FB06E' },
  'pak-choi': { type: 'notched', stem: '#E6F0D6', leaf: '#4FB06E' },
  'red-turnip': { type: 'notched', stem: '#C25E82', leaf: '#4FB06E' },
  'white-radish': { type: 'heart', stem: '#EEF2E6', leaf: '#4FB06E' },
  'pink-radish': { type: 'heart', stem: '#E87BA6', leaf: '#4FB06E' },
  'red-radish': { type: 'heart', stem: '#D14B5A', leaf: '#4FB06E' },
  coriander: { type: 'coriander', stem: '#CDE8A8', leaf: '#3E9B55' },
  mustard: { type: 'notched', stem: '#CDE8A8', leaf: '#4FB06E' },
  fenugreek: { type: 'oblong', stem: '#DCEFBE', leaf: '#4FB06E' },
  kale: { type: 'ruffle', stem: '#DCEFBE', leaf: '#4E9A7E' },
  beetroot: { type: 'lance', stem: '#B0433A', leaf: '#6E9B43' },
  'green-amaranth': { type: 'lance', stem: '#7FB24A', leaf: '#5BA64E' },
  'red-amaranth': { type: 'lance', stem: '#B0433A', leaf: '#9B3A52' },
  amaranth: { type: 'lance', stem: '#B0433A', leaf: '#9B3A52' },
  sunflower: { type: 'paddle', stem: '#E6F0D6', leaf: '#4FB06E' },
  'pea-shoots': { type: 'pea', stem: '#7FB24A', leaf: '#4FB06E' },
};

export default GREEN_ART;
