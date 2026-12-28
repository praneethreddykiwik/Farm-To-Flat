/**
 * MicroVibe by Fooducia — the microgreens launch catalogue (M2, M4, M14a content).
 *
 * The greens and the four packs, with the story-card copy, taste/vitamin/dish fields, nutrition
 * screen, storage and label text that Rapture7 delivered (story-cards PDF + load sheet v4). Pack
 * composition follows the owner's "MicroVibe Greens" list for greens-per-pack, consumption and
 * storage. This is the seed; packs/sizes/prices become admin-editable later (M2). Money is paise.
 *
 * Pack composition is marked `provisional: true` — the list names a core set "and more seasonal
 * microgreens", so the app shows a "greens vary by season" note. The grams per green per size and
 * the Ultimate week-to-week rotation are still owner-owned (R18/R19).
 *
 * On-screen wording follows the Build Specification + Story Cards v4 to the letter (SPEC A/B):
 * benefits appear ONLY as the approved vitamin phrases in `goodFor` / NUTRITION — about 40 words,
 * no numbers or references, and no disease, organ or "detox" wording (R-story-card rules). The
 * owner's stronger "MicroVibe" marketing claims are deliberately NOT surfaced in the app.
 */

/** FSSAI-safe benefit lines, reused across greens so the wording never drifts. */
const VIT = {
  C: { v: 'Vitamin C', d: 'supports normal immune function' },
  K: { v: 'Vitamin K', d: 'helps blood clot normally' },
  A: { v: 'Vitamin A (beta-carotene)', d: 'for normal vision and skin' },
};

/**
 * The greens (M4). `names` carries Telugu + Hindi for R27 i18n; the app shows the language the
 * household reads. `illus` is the placeholder-illustration palette (stem/leaf) until the real M14a
 * photos land. The MicroVibe greens (coriander, red radish, green & red amaranth) are added here.
 */
export const GREENS = [
  {
    key: 'broccoli',
    name: 'Broccoli greens',
    names: { te: 'బ్రోకలీ', hi: 'ब्रोकली' },
    hook: 'The gentle one. Start here if microgreens are new.',
    taste: 'Mild · tender',
    goodFor: [VIT.C, VIT.K],
    uses: ['Poha', 'Veg sandwich', 'Curd rice'],
    illus: { stem: '#CDE8A8', leaf: '#4FB06E' },
  },
  {
    key: 'pak-choi',
    name: 'Pak choi greens',
    names: { te: 'పాక్ చోయ్', hi: 'पाक चोय' },
    hook: 'Mild and juicy, happy in almost any bowl.',
    taste: 'Mild · juicy',
    goodFor: [VIT.C],
    uses: ['Hot rasam', 'Noodles', 'Clear soup'],
    illus: { stem: '#E6F0D6', leaf: '#4FB06E' },
  },
  {
    key: 'red-turnip',
    name: 'Red turnip greens',
    names: { te: 'ఎర్ర టర్నిప్', hi: 'लाल शलजम' },
    hook: 'A small peppery lift for a plain plate.',
    taste: 'Lightly peppery · crisp',
    goodFor: [VIT.C, VIT.K],
    uses: ['Pesarattu', 'Cucumber salad', 'Wraps'],
    illus: { stem: '#C25E82', leaf: '#4FB06E' },
  },
  {
    key: 'white-radish',
    name: 'White radish greens',
    names: { te: 'తెల్ల ముల్లంగి', hi: 'सफ़ेद मूली' },
    hook: 'All the bite of mullangi, in a handful.',
    taste: 'Peppery · crunchy',
    goodFor: [VIT.C, VIT.K],
    uses: ['Curd rice', 'Sandwich', 'Raita'],
    illus: { stem: '#EEF2E6', leaf: '#4FB06E' },
  },
  {
    key: 'pink-radish',
    name: 'Pink radish greens',
    names: { te: 'గులాబీ ముల్లంగి', hi: 'गुलाबी मूली' },
    hook: 'Peppery shoots with pink stems.',
    taste: 'Peppery · crisp',
    goodFor: [VIT.C, VIT.K],
    uses: ['Dosa', 'Omelette', 'Curd rice'],
    illus: { stem: '#E87BA6', leaf: '#4FB06E' },
  },
  {
    key: 'red-radish',
    name: 'Red radish greens',
    names: { te: 'ఎర్ర ముల్లంగి', hi: 'लाल मूली' },
    hook: 'A bright, peppery bite on crimson stems.',
    taste: 'Peppery · crunchy',
    goodFor: [VIT.C, VIT.K],
    uses: ['Chaat', 'Sandwich', 'Raita'],
    illus: { stem: '#D14B5A', leaf: '#4FB06E' },
  },
  {
    key: 'coriander',
    name: 'Coriander greens',
    names: { te: 'కొత్తిమీర', hi: 'धनिया' },
    hook: 'Kothimeera as tender shoots — all the aroma, none of the chopping.',
    taste: 'Citrusy · fragrant',
    goodFor: [VIT.C, VIT.K],
    uses: ['Dal', 'Chutney', 'Curd rice'],
    illus: { stem: '#CDE8A8', leaf: '#3E9B55' },
  },
  {
    key: 'mustard',
    name: 'Mustard greens',
    names: { te: 'ఆవ ఆకులు', hi: 'सरसों' },
    hook: 'The sharp one. A little wakes up pappu.',
    taste: 'Sharp · tender',
    goodFor: [VIT.C, VIT.A],
    uses: ['Pappu annam', 'Boiled eggs', 'Aloo chaat'],
    illus: { stem: '#CDE8A8', leaf: '#4FB06E' },
  },
  {
    key: 'fenugreek',
    name: 'Fenugreek greens',
    names: { te: 'మెంతికూర', hi: 'मेथी' },
    hook: 'Menthikura, harvested young and gently bitter.',
    taste: 'Lightly bitter · nutty',
    goodFor: [VIT.C],
    uses: ['Dal', 'Chapati roll', 'Khichdi'],
    illus: { stem: '#DCEFBE', leaf: '#4FB06E' },
  },
  {
    key: 'kale',
    name: 'Kale greens',
    names: { te: 'కేల్', hi: 'केल' },
    hook: 'The kale taste, without the chewing.',
    taste: 'Mild, earthy · tender',
    goodFor: [VIT.C, VIT.A],
    uses: ['Upma', 'Smoothie', 'Sandwich'],
    illus: { stem: '#DCEFBE', leaf: '#4E9A7E' },
  },
  {
    key: 'beetroot',
    name: 'Beetroot greens',
    names: { te: 'బీట్‌రూట్', hi: 'चुकंदर' },
    hook: 'Tastes of beetroot, without the peeling.',
    taste: 'Sweet, earthy · juicy',
    goodFor: [VIT.C, VIT.A],
    uses: ['Carrot salad', 'Idli and chutney', 'Raita'],
    illus: { stem: '#B0433A', leaf: '#6E9B43' },
  },
  {
    key: 'green-amaranth',
    name: 'Green amaranth greens',
    names: { te: 'తోటకూర', hi: 'हरी चौलाई' },
    hook: 'Thotakura, harvested young and mild.',
    taste: 'Mild, earthy · delicate',
    goodFor: [VIT.K, VIT.A],
    uses: ['Pesara pappu', 'Lemon rice', 'Salad'],
    illus: { stem: '#7FB24A', leaf: '#5BA64E' },
  },
  {
    key: 'red-amaranth',
    name: 'Red amaranth greens',
    names: { te: 'ఎర్ర తోటకూర', hi: 'लाल चौलाई' },
    hook: 'Jewel-red thotakura — a splash of colour on the plate.',
    taste: 'Mild, earthy · delicate',
    goodFor: [VIT.K, VIT.A],
    uses: ['Pappu', 'Lemon rice', 'Salad'],
    illus: { stem: '#B0433A', leaf: '#9B3A52' },
  },
  {
    key: 'amaranth',
    name: 'Amaranth greens',
    names: { te: 'తోటకూర', hi: 'चौलाई' },
    hook: 'Thotakura, harvested young.',
    taste: 'Mild, earthy · delicate',
    goodFor: [VIT.K, VIT.A],
    uses: ['Pesara pappu', 'Lemon rice', 'Salad'],
    illus: { stem: '#B0433A', leaf: '#9B3A52' },
  },
  {
    key: 'sunflower',
    name: 'Sunflower greens',
    names: { te: 'పొద్దుతిరుగుడు', hi: 'सूरजमुखी' },
    hook: 'The crunchy one. A snack after a rinse.',
    taste: 'Nutty · crunchy',
    goodFor: [VIT.C],
    uses: ['Salad', 'Chapati roll', 'Straight, as a snack'],
    illus: { stem: '#E6F0D6', leaf: '#4FB06E' },
  },
  {
    key: 'pea-shoots',
    name: 'Pea shoots',
    names: { te: 'బఠానీ ఆకులు', hi: 'मटर के पत्ते' },
    hook: 'Fresh green peas, in leaf form.',
    taste: 'Sweet pea · crisp',
    goodFor: [VIT.C, VIT.A],
    uses: ['Veg pulao', 'Pasta', 'Salad'],
    illus: { stem: '#7FB24A', leaf: '#4FB06E' },
  },
];

/** key → green, for quick lookup when a pack lists its greens. */
export const GREEN_BY_KEY = Object.fromEntries(GREENS.map((g) => [g.key, g]));

/**
 * The "What's inside" nutrition screen (M7), shown per pack and on My subscription. FSSAI note:
 * a benefit line appears only where 100 g reaches the set level; the rest are amounts only.
 */
export const NUTRITION = {
  whatTheyDo: [
    {
      nutrient: 'Vitamin C',
      text: 'Supports normal immune function. Helps the body absorb iron.',
      where: 'Most greens',
    },
    {
      nutrient: 'Vitamin K',
      text: 'Helps blood clot normally.',
      where: 'Broccoli, radish, amaranth and more',
    },
    {
      nutrient: 'Vitamin A (beta-carotene)',
      text: 'For normal vision and skin.',
      where: 'Mustard, amaranth, pea shoots and more',
    },
    { nutrient: 'Fibre', text: 'Helps digestion.', where: 'Sunflower' },
  ],
  alsoInside: [
    { nutrient: 'Protein', amount: '1.4–4.4 g' },
    { nutrient: 'Fibre', amount: '0.5–3.6 g' },
    { nutrient: 'Calcium', amount: '31–165 mg' },
    { nutrient: 'Iron', amount: '0.3–2.6 mg' },
  ],
  note: "100 g is one person's box for a week. Typical amounts from published studies; they vary by green.",
  fssai:
    'A benefit line is shown only where 100 g reaches the FSSAI level for that nutrient. A food, not a treatment.',
};

/** Storage card (M7, every pack page) and the vitamin-K medicine line (every pack page). */
export const STORAGE = [
  { label: 'Keep', text: 'In the closed box, in the fridge.' },
  { label: 'Best within', text: '5 to 7 days of delivery.' },
  { label: 'Wash', text: 'Only what you are about to eat.' },
  { label: 'Use', text: 'Add last, off the heat.' },
];

/** Recommended daily amount (MicroVibe list): about 15 g a day per person. */
export const CONSUMPTION =
  'About 15 g a day per person — a generous handful on whatever is on the plate.';

export const MEDICINE_LINE =
  'On a blood-thinning medicine such as warfarin? These greens contain vitamin K. Keep the amount you eat steady, and ask your doctor first.';

/** Standard three sizes. gramsPerWeek is per the spec; servings at ~1 serving = 10–15 g. */
const SIZES = (daily, couple, family) => [
  { key: 'single', label: 'Single', gramsPerWeek: 100, servingsPerWeek: 7, pricePaise: daily },
  { key: 'couple', label: 'Couple', gramsPerWeek: 200, servingsPerWeek: 14, pricePaise: couple },
  { key: 'family', label: 'Family', gramsPerWeek: 400, servingsPerWeek: 28, pricePaise: family },
];

/**
 * The four launch packs (M2 seed). `taxRatePct` starts at 0 — the app's blanket 18% must never
 * apply to a subscription (R14). `greens` is the owner's MicroVibe core list (marked provisional —
 * "and more seasonal microgreens"); `summary` is the one-line pack summary from Story Cards v4.
 * Prices are monthly (four boxes) in paise.
 */
export const PACKS = [
  {
    id: 'daily-wellness',
    name: 'Daily Wellness Pack',
    summary: 'An easy mix for every day. Add a handful to whatever is already on the plate.',
    taxRatePct: 0,
    sizes: SIZES(120000, 240000, 480000),
    greens: [
      'sunflower',
      'broccoli',
      'green-amaranth',
      'red-amaranth',
      'white-radish',
      'red-radish',
      'coriander',
      'mustard',
    ],
    provisional: true,
  },
  {
    id: 'immunity-antioxidant',
    name: 'Immunity & Antioxidant Pack',
    summary:
      'Greens with vitamin C, which supports normal immune function. Add them raw, at the end.',
    taxRatePct: 0,
    sizes: SIZES(130000, 260000, 520000),
    greens: [
      'broccoli',
      'red-amaranth',
      'red-radish',
      'white-radish',
      'mustard',
      'coriander',
      'fenugreek',
      'green-amaranth',
    ],
    provisional: true,
  },
  {
    id: 'diabetic-wellness',
    name: 'Diabetic Wellness Pack',
    summary:
      "Fresh greens to add to everyday meals. A food, not a treatment: keep following your doctor's advice.",
    taxRatePct: 0,
    sizes: SIZES(140000, 280000, 560000),
    greens: [
      'broccoli',
      'fenugreek',
      'white-radish',
      'green-amaranth',
      'coriander',
      'mustard',
      'sunflower',
      'red-radish',
    ],
    provisional: true,
  },
  {
    id: 'ultimate-wellness',
    name: 'Ultimate Wellness Box',
    summary: 'The changing box. A wider mix, with different greens through the month.',
    taxRatePct: 0,
    sizes: SIZES(160000, 320000, 640000),
    greens: [
      'broccoli',
      'red-amaranth',
      'green-amaranth',
      'sunflower',
      'fenugreek',
      'white-radish',
      'red-radish',
      'coriander',
      'mustard',
    ],
    provisional: true,
  },
];

export const PACK_BY_ID = Object.fromEntries(PACKS.map((p) => [p.id, p]));

/** Label wording (M18). `[date]`/`[greens]`/`[code]` are filled per box when a box is generated. */
export const LABEL = {
  front: [
    'Pack name · Single, Couple or Family',
    'Microgreens, harvested the evening before delivery',
    'Net weight: 100 g / 200 g / 400 g',
  ],
  back: [
    'In this box: [greens]',
    'Harvested on [date] · Use by [date] · Order [code]',
    'Keep in this box, in the fridge. Wash just before eating. Add last, off the heat.',
    MEDICINE_LINE,
    'Licence number, packed-by and marketed-by lines, price, customer care',
  ],
};

/**
 * Protein, fibre, calcium and iron per green, per 100 g of fresh microgreens (SPEC B p8, the
 * "by green" table). A dash means no usable figure was found in the studies. These amounts show on
 * the Nutrition screen WITHOUT a benefit line — FSSAI allows a benefit line only above a set level,
 * which calcium, iron and protein do not dependably reach, so the screen gives amounts only. A
 * pre-launch lab test of the grower's own greens replaces these study ranges before go-live. The
 * MicroVibe-only greens (red radish, coriander, the amaranth split) have no separate study figure.
 */
const N = (protein, fibre, calcium, iron) => ({ protein, fibre, calcium, iron });
const DASH = '—';
const GREEN_NUTRI = {
  broccoli: N('2.2 g', '0.5 g', '112–165 mg', '0.6–2.6 mg'),
  'pak-choi': N('2.3 g', DASH, DASH, DASH),
  'red-turnip': N(DASH, DASH, '57 mg', '0.6 mg'),
  'white-radish': N('2.6 g', '1.8 g', '55 mg', '1.0 mg'),
  'pink-radish': N('3.4 g', DASH, DASH, DASH),
  'red-radish': N(DASH, DASH, DASH, DASH),
  coriander: N(DASH, DASH, DASH, DASH),
  mustard: N('2.8 g', '2.1 g', '31–40 mg', '0.3–0.4 mg'),
  // Fenugreek iron is left off the screen: studies differ more than tenfold (SPEC B p8).
  fenugreek: N('4.0–4.4 g', DASH, '37 mg', DASH),
  kale: N('3.2 g', DASH, '31–40 mg', '0.3–0.4 mg'),
  beetroot: N('2.9–4.3 g', DASH, '67 mg', '0.7 mg'),
  amaranth: N('1.4–2.0 g', DASH, '82 mg', '1.0 mg'),
  'green-amaranth': N('1.4–2.0 g', DASH, '82 mg', '1.0 mg'),
  'red-amaranth': N('1.4–2.0 g', DASH, '82 mg', '1.0 mg'),
  sunflower: N('3.9 g', '3.6 g', '149 mg', '0.5 mg'),
  'pea-shoots': N('3.7 g', DASH, '99 mg', '1.0 mg'),
};

/**
 * A green shaped for the app's story card (M4/M14a). `image` is the owner's uploaded photo URL (the
 * real M14a photography); `illus` stays as the designed fallback palette for any green without one.
 * `nutri` carries the per-100 g amounts for the Nutrition screen's "by green" table.
 */
export const greenCard = (g) => ({
  key: g.key,
  name: g.name,
  names: g.names,
  hook: g.hook,
  taste: g.taste,
  goodFor: g.goodFor,
  uses: g.uses,
  illus: g.illus,
  image: g.image ?? null,
  nutri: GREEN_NUTRI[g.key] ?? null,
});

/** A pack shaped for the plans list / detail (hydrated greens, nutrition, storage). */
export const packView = (p) => ({
  id: p.id,
  name: p.name,
  summary: p.summary,
  taxRatePct: p.taxRatePct,
  // The owner's pack photo (M14a). Null until uploaded — the app draws its designed leaf tile then.
  image: p.image ?? null,
  sizes: p.sizes.map((s) => ({ ...s })),
  greens: p.greens
    .map((k) => GREEN_BY_KEY[k])
    .filter(Boolean)
    .map(greenCard),
  greensProvisional: !!p.provisional,
  nutrition: NUTRITION,
  storage: STORAGE,
  consumption: CONSUMPTION,
  medicineLine: MEDICINE_LINE,
});
