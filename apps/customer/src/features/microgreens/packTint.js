/**
 * Microgreens pack tints — the per-pack gradient + accent that gives the subscription section its
 * own look (a greenhouse feel: lime on night, mint, butter, sky), distinct from the regular shop
 * even though both draw from the same "linen and leaf" tokens. Deterministic by pack id, so a pack
 * wears the same colour on the browse grid, its story screen and the review/checkout.
 */
import { colors } from '../../theme';

/**
 * Light tiles, cycled by pack. grad = the tile gradient; leaf/sprout = the sprout-mark fills.
 * @type {{ key: string, grad: [string, string], leaf: string, sprout: string, dark?: boolean }[]}
 */
export const MG_TINTS = [
  { key: 'green', grad: ['#DDF0E4', '#BFE9D0'], leaf: '#1E7A4C', sprout: '#9FD12C' },
  { key: 'butter', grad: ['#FBEFD2', '#F4E9B7'], leaf: '#D89B1A', sprout: '#E7B44D' },
  { key: 'sky', grad: ['#CFE2F3', '#A9CBEA'], leaf: '#3E86A3', sprout: '#6FB0C9' },
];

/**
 * The "all greens / rotating" pack: a dark night card with a lime sprout — the hero of the grid.
 * @type {{ key: string, grad: [string, string], leaf: string, sprout: string, dark: boolean }}
 */
export const MG_DARK = {
  key: 'dark',
  grad: [colors.leaf, colors.night],
  leaf: colors.sprout,
  sprout: colors.sproutDeep,
  dark: true,
};

/**
 * Premium colour tiers for the packs. The cheapest pack keeps the brand lime ("basic, let it be");
 * each dearer pack climbs a researched premium ladder — the same cue a card or membership tier uses:
 * green (entry) → aqua/teal → amethyst violet → champagne gold (the top "Ultimate" box). Every accent
 * is light enough to carry dark `ink` text (same contract as the accent Button) and reads clearly on
 * the near-black ground. `grad` is a deep, tier-tinted two-stop fill for the pass/ticket so it feels
 * like a premium pass in that pack's colour; `glow` tints the grow-light behind the hero.
 * @type {{ key: string, name: string, accent: string, ink: string, edge: string, chip: string, grad: [string, string] }[]}
 */
export const TIERS = [
  {
    key: 'verdant',
    name: 'Verdant',
    accent: '#9FD12C',
    ink: '#0C1A0C',
    edge: 'rgba(159,209,44,0.38)',
    chip: 'rgba(159,209,44,0.14)',
    grad: ['#14240F', '#0A1209'],
  },
  {
    key: 'aqua',
    name: 'Aqua',
    accent: '#34E0B8',
    ink: '#05231C',
    edge: 'rgba(52,224,184,0.40)',
    chip: 'rgba(52,224,184,0.14)',
    grad: ['#0B2420', '#07130F'],
  },
  {
    key: 'violet',
    name: 'Amethyst',
    accent: '#B49BFF',
    ink: '#160F33',
    edge: 'rgba(180,155,255,0.42)',
    chip: 'rgba(180,155,255,0.16)',
    grad: ['#191331', '#0C0A17'],
  },
  {
    key: 'gold',
    name: 'Gold',
    accent: '#E8C878',
    ink: '#241A06',
    edge: 'rgba(232,200,120,0.46)',
    chip: 'rgba(232,200,120,0.16)',
    grad: ['#241C0C', '#140F08'],
  },
];

/** The cheapest monthly price across a pack's sizes — the number the browse card shows. */
const fromPaise = (p) =>
  Math.min(Infinity, ...(p?.sizes || []).map((s) => Number(s.pricePaise) || Infinity));

/**
 * The premium tier for a pack: its rank by price among all packs (cheapest = tier 0), so the dearer
 * the pack, the higher up the ladder — the priciest ("Ultimate") lands on gold. Ranking by the whole
 * list (not the pack alone) keeps the colours stable and ordered; a short list just stops early, a
 * long one clamps the extras to the top tier. Falls back to the first tier when the list is missing.
 * @param {{ id?: string, planId?: string }} plan
 * @param {any[]} plans
 */
export function packTier(plan, plans = []) {
  const id = plan?.id || plan?.planId || '';
  if (!id || !plans.length) return TIERS[0];
  const ranked = plans
    .map((p, i) => ({ id: p.id, price: fromPaise(p), i }))
    .sort((a, b) => a.price - b.price || a.i - b.i);
  const idx = ranked.findIndex((r) => r.id === id);
  return TIERS[Math.max(0, Math.min(TIERS.length - 1, idx === -1 ? 0 : idx))];
}

/** Stable small hash so a pack's tint never shifts between renders or screens. */
function hash(s = '') {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

/**
 * The light tile tint for a pack, picked from MG_TINTS by a stable hash of its id (so a pack keeps
 * the same colour across screens). The dark MG_DARK card is chosen by the browse screen for the
 * premium / all-greens pack — not here, because that depends on the whole pack list.
 * @param {{ id?: string, planId?: string }} plan
 */
export function packTint(plan) {
  const id = plan?.id || plan?.planId || '';
  return MG_TINTS[hash(id) % MG_TINTS.length];
}

/** The premium pack's id (the dark "all greens" card) — the single dearest pack, if one stands out. */
export function premiumPackId(plans = []) {
  const price = (p) => Math.max(0, ...(p.sizes || []).map((s) => Number(s.pricePaise) || 0));
  let top = null;
  let topN = -1;
  let tie = false;
  for (const p of plans) {
    const n = price(p);
    if (n > topN) {
      topN = n;
      top = p;
      tie = false;
    } else if (n === topN) {
      tie = true;
    }
  }
  return tie || topN <= 0 ? null : top?.id || null;
}
