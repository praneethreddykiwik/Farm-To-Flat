/**
 * Per-green art spec for {@link MicrogreenArt}: the seedling silhouette (`type`) and a stem/leaf
 * colour fallback for the rare case a green arrives without its `illus` palette. The live colours
 * come from the API (`greenCard.illus`); these mirror apps/api/src/data/microgreens-packs.js so a
 * tile still draws correctly offline / in the mock.
 *
 * `type` picks the shape:
 *   sprout    — slender forked cotyledons (the brassicas, radishes, beet, amaranth, mustard, fenugreek)
 *   pea       — rounder paired leaflets with a curling tendril (pea shoots)
 *   sunflower — broad cotyledons carrying the striped seed hull (sunflower)
 *   ruffle    — a fuller, extra-leaflet crown (kale)
 */
export const GREEN_ART = {
  broccoli: { type: 'sprout', stem: '#CDE8A8', leaf: '#4FB06E' },
  'pak-choi': { type: 'sprout', stem: '#E6F0D6', leaf: '#4FB06E' },
  'red-turnip': { type: 'sprout', stem: '#C25E82', leaf: '#4FB06E' },
  'white-radish': { type: 'sprout', stem: '#EEF2E6', leaf: '#4FB06E' },
  'pink-radish': { type: 'sprout', stem: '#E87BA6', leaf: '#4FB06E' },
  mustard: { type: 'sprout', stem: '#CDE8A8', leaf: '#4FB06E' },
  fenugreek: { type: 'sprout', stem: '#DCEFBE', leaf: '#4FB06E' },
  kale: { type: 'ruffle', stem: '#DCEFBE', leaf: '#4E9A7E' },
  beetroot: { type: 'sprout', stem: '#B0433A', leaf: '#6E9B43' },
  amaranth: { type: 'sprout', stem: '#B0433A', leaf: '#9B3A52' },
  sunflower: { type: 'sunflower', stem: '#E6F0D6', leaf: '#4FB06E' },
  'pea-shoots': { type: 'pea', stem: '#7FB24A', leaf: '#4FB06E' },
};

export default GREEN_ART;
