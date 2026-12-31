/**
 * Per-green art spec for {@link MicrogreenArt}: the seedling silhouette (`type`), a stem/leaf colour
 * fallback for the rare case a green arrives without its `illus` palette, and an optional client-only
 * colour `nudge` for realism.
 *
 * The fallback `stem`/`leaf` mirror apps/api/src/data/microgreens-packs.js so a tile still draws
 * correctly offline / in the mock. The live colours normally come from the API (`greenCard.illus`);
 * `nudge`, where present, is applied in preference to make a few greens truer to life (amaranth
 * redder, kale bluer, beetroot a deeper red). These nudges are CLIENT-ONLY — the API seed is never
 * changed; the mirror above still matches the seed's `illus` values.
 *
 * `type` picks the parameterised cotyledon shape in MicrogreenArt's ARCH table:
 *   heart        — small slim notched brassica cotyledon            (broccoli)
 *   heartLarge   — large deep-notched heart, thick stems            (white radish, pink radish)
 *   roundNotched — short, rounded, slight notch                     (pak choi)
 *   notchedSmall — small notched                                    (red turnip)
 *   fine         — very small, fine notched                         (mustard)
 *   oblong       — slender rounded oblong                           (fenugreek)
 *   ruffle       — fuller ruffled crown                             (kale)
 *   lance        — narrow pointed lance                             (beetroot)
 *   lanceTiny    — tiny narrow lance                                (amaranth)
 *   paddlePair   — broad smooth paddle pair, no seed hull           (sunflower)
 *   peaTendril   — rounded paired leaflets + curling tendrils       (pea shoots)
 */
export const GREEN_ART = {
  broccoli: { type: 'heart', stem: '#CDE8A8', leaf: '#4FB06E' },
  'pak-choi': { type: 'roundNotched', stem: '#E6F0D6', leaf: '#4FB06E' },
  'red-turnip': { type: 'notchedSmall', stem: '#C25E82', leaf: '#4FB06E' },
  'white-radish': { type: 'heartLarge', stem: '#EEF2E6', leaf: '#4FB06E' },
  'pink-radish': { type: 'heartLarge', stem: '#E87BA6', leaf: '#4FB06E' },
  mustard: { type: 'fine', stem: '#CDE8A8', leaf: '#4FB06E' },
  fenugreek: { type: 'oblong', stem: '#DCEFBE', leaf: '#4FB06E' },
  kale: { type: 'ruffle', stem: '#DCEFBE', leaf: '#4E9A7E', nudge: { leaf: '#4A8E86' } },
  beetroot: { type: 'lance', stem: '#B0433A', leaf: '#6E9B43', nudge: { stem: '#8E2F2A' } },
  amaranth: {
    type: 'lanceTiny',
    stem: '#B0433A',
    leaf: '#9B3A52',
    nudge: { leaf: '#B4305A', stem: '#9E2F3A' },
  },
  sunflower: { type: 'paddlePair', stem: '#E6F0D6', leaf: '#4FB06E' },
  'pea-shoots': { type: 'peaTendril', stem: '#7FB24A', leaf: '#4FB06E' },
  // MicroVibe additions (31 Dec 2026): coriander, the two amaranths and red radish.
  coriander: { type: 'roundNotched', stem: '#CDE8A8', leaf: '#4FB06E' },
  'green-amaranth': { type: 'lanceTiny', stem: '#7FB24A', leaf: '#4FB06E' },
  'red-amaranth': {
    type: 'lanceTiny',
    stem: '#B0433A',
    leaf: '#9B3A52',
    nudge: { leaf: '#B4305A', stem: '#9E2F3A' },
  },
  'red-radish': { type: 'heartLarge', stem: '#D7443A', leaf: '#4FB06E' },
};

export default GREEN_ART;
