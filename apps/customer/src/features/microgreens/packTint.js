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
 * Premium colour tiers for the packs — a researched premium ladder, the same cue a card or
 * membership tier uses: leaf-green (entry) → teal → amethyst violet → bronze gold (the top
 * "Ultimate" box). Tuned for the LIGHT module: each `accent` is a deep jewel tone that reads as text
 * on white AND carries white `ink` on a solid pill/button. `chip` is a soft tint for a quiet fill,
 * `edge` a hairline border, and `grad` a PALE two-stop fill for the pass/ticket so the pass reads as
 * a softly tinted boarding-pass in that pack's colour (dark text on it); `glow` tints the soft halo
 * behind the hero. `wash` is a clearly-tinted full-screen background for the browse carousel — the
 * whole landing fades to the active pack's colour as you swipe, so each pack reads as its own world
 * while white cards and dark text stay legible on it.
 * @type {{ key: string, name: string, accent: string, ink: string, edge: string, chip: string, grad: [string, string], wash: string, motif: string }[]}
 */
export const TIERS = [
  {
    key: 'verdant',
    name: 'Verdant',
    accent: '#1E7A4C',
    ink: '#FFFFFF',
    edge: 'rgba(30,122,76,0.22)',
    chip: '#DDF0E4',
    grad: ['#E3F2E8', '#CDE9D7'],
    wash: '#D6EEDF',
    motif: '#8FC6A3',
  },
  {
    key: 'aqua',
    name: 'Aqua',
    accent: '#0E7E86',
    ink: '#FFFFFF',
    edge: 'rgba(14,126,134,0.22)',
    chip: '#D7EEEF',
    grad: ['#DCF1F1', '#C3E8E9'],
    wash: '#CFEBEC',
    motif: '#7FC9CC',
  },
  {
    key: 'violet',
    name: 'Amethyst',
    accent: '#6D4BC7',
    ink: '#FFFFFF',
    edge: 'rgba(109,75,199,0.22)',
    chip: '#E8E0F8',
    grad: ['#ECE6F9', '#DED3F3'],
    wash: '#E1D8F5',
    motif: '#B29BE6',
  },
  {
    key: 'gold',
    name: 'Gold',
    accent: '#A9791C',
    ink: '#FFFFFF',
    edge: 'rgba(169,121,28,0.26)',
    chip: '#F3E8CC',
    grad: ['#F6EDD6', '#EFE0BE'],
    wash: '#F1E4C2',
    motif: '#D4B46A',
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
