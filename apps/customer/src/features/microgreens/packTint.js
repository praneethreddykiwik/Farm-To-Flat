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
