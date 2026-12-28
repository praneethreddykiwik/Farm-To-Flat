/**
 * MicroVibe by Fooducia — the microgreens launch catalogue (M2, M4, M14a content).
 *
 * The greens and the four packs, with the story-card copy, taste/vitamin/dish fields, nutrition
 * screen, storage and label text that Rapture7 delivered (story-cards PDF + load sheet v4), updated
 * with the owner's "MicroVibe Greens" list (greens per pack, benefits, consumption & storage). This
 * is the seed; packs/sizes/prices become admin-editable later (M2). Money is always integer paise.
 *
 * Pack composition follows the owner's MicroVibe list and is marked `provisional: true` — the list
 * names a core set "and more seasonal microgreens", so the app shows a "greens vary by season" note.
 * The grams per green per size and the Ultimate week-to-week rotation are still owner-owned.
 *
 * Note on benefits (`benefits` per pack): these are the owner's own marketing claims from the
 * MicroVibe list and go beyond the FSSAI-safe per-green vitamin lines kept in `goodFor`. They are
 * published at the owner's direction; the FSSAI consultant should review them before launch.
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
  { label: 'Keep', text: 'Refrigerate on arrival, in the closed box at 2–5 °C.' },
  { label: 'Best within', text: '5 to 7 days of delivery.' },
  { label: 'Wash', text: 'Only what you are about to eat — not before.' },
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
 * "and more seasonal microgreens"); `summary` and `benefits` are the delivered copy. Prices are
 * monthly (four boxes) in paise.
 */
export const PACKS = [
  {
    id: 'daily-wellness',
    name: 'Daily Wellness Pack',
    summary: 'An easy mix for every day. Add a handful to whatever is already on the plate.',
    benefits: [
      'Everyday nutrition',
      'Energy support',
      'Supports digestion',
      'General immunity',
      'Bone health',
      'Heart health',
      'Healthy skin & hair',
    ],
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
    benefits: [
      'Rich in antioxidants',
      'Supports immune function',
      'Helps reduce oxidative stress',
      'Supports healthy aging',
      'Supports skin health',
      'Supports cellular protection',
    ],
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
    benefits: [
      'Supports healthy blood sugar management*',
      'High fiber',
      'Supports metabolism',
      'Heart-friendly nutrition',
      'Rich in vitamins and minerals',
      'Helps maintain energy',
    ],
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
    benefits: [
      'Maximum nutritional diversity',
      'Rich in vitamins A, C, E & K',
      'Protein and minerals',
      'Antioxidants',
      'Supports heart health',
      'Supports immunity',
      'Supports digestion',
      'Bone health',
      'Healthy skin',
      'Energy support',
    ],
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
    'Keep in this box, in the fridge at 2–5 °C. Wash just before eating. Add last, off the heat.',
    MEDICINE_LINE,
    'Licence number, packed-by and marketed-by lines, price, customer care',
  ],
};

/**
 * A green shaped for the app's story card (M4/M14a). `image` is the owner's uploaded photo URL (the
 * real M14a photography); `illus` stays as the designed fallback palette for any green without one.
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
});

/** A pack shaped for the plans list / detail (hydrated greens, nutrition, storage, benefits). */
export const packView = (p) => ({
  id: p.id,
  name: p.name,
  summary: p.summary,
  benefits: p.benefits ?? [],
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
