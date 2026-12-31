/**
 * Microgreens LIGHT-mode per-plan theme — the companion to {@link ./packTint.js} and
 * {@link ./dark.js}. The original microgreens flow runs as a dark greenhouse (see dark.js, DARK);
 * this file is the additive LIGHT token set for the redesign so a screen can swap dark→light
 * cleanly by reading its colours from `planLight(packId)` instead of `DARK` + `packTier`.
 *
 * Mapped BY PACK ID (not by price rank), so each of the four real packs keeps its own calm,
 * editorial colour wherever it appears. There are exactly four packs — no "signature" tier.
 *
 * Shape mirrors packTint's tier object closely enough that a screen written against one can move to
 * the other: { accent, bg, ink, ink2, cup, chip, ctaInk, border, surface } (+ accentSoft on the
 * Ultimate pack, which uses a softer pink for its price accent).
 */

/** '#RRGGBB' → [r,g,b] */
function toRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Mix `hex` over `onto` at alpha `a` (0..1) and return a solid '#RRGGBB'. */
function mix(hex, onto, a) {
  const [r1, g1, b1] = toRgb(hex);
  const [r2, g2, b2] = toRgb(onto);
  const m = (x, y) => Math.round(x * a + y * (1 - a));
  const to2 = (c) => c.toString(16).padStart(2, '0');
  return `#${to2(m(r1, r2))}${to2(m(g1, g2))}${to2(m(b1, b2))}`;
}

/** The cup hero tile is a solid black well with a near-black centre, on every pack. */
export const CUP_TILE = { bg: '#000000', center: '#0B0B0C' };

/**
 * Shared colour-coded "in this pack" green chips (the artifact tints each green by family):
 * leafy greens read green, red/pink/beet greens read warm-red, the pungent ones (mustard,
 * fenugreek) read amber, and anything unclassified falls back to a quiet neutral.
 */
export const CHIP_COLORS = {
  green: { bg: '#EBF3E6', ink: '#2C5A1E' },
  red: { bg: '#F6D5C8', ink: '#8A3B1F' },
  amber: { bg: '#FBEFD2', ink: '#8A5A12' },
  neutral: { bg: 'rgba(0,0,0,0.05)', ink: '#8C7A58' },
};

/**
 * Pick a chip family for a green by its key. Red/pink/beet greens → 'red'; mustard/fenugreek →
 * 'amber'; everything else → 'green'. (green-amaranth stays green, red-amaranth reads red.)
 * @param {string} [key]
 * @returns {'green'|'red'|'amber'}
 */
export function greenChipTone(key) {
  const k = String(key || '').toLowerCase();
  if (/red|pink|beet/.test(k)) return 'red';
  if (/mustard|fenugreek/.test(k)) return 'amber';
  return 'green';
}

/**
 * The dark-glass sticky-bar tone for each pack (the artifact floats a near-black bar in the pack's
 * own hue, with the accent used for the price and the CTA). Keyed by pack id.
 */
const PACK_BAR = {
  'daily-wellness': 'rgba(14,27,20,0.92)',
  'immunity-antioxidant': 'rgba(30,18,6,0.92)',
  'diabetic-wellness': 'rgba(8,26,32,0.92)',
  'ultimate-wellness': 'rgba(22,18,8,0.92)',
};

/** Shared light tokens — the same on every pack. */
export const LIGHT = {
  /** Card / sheet surface that floats over the page bg. */
  surface: '#FFFFFF',
  /** Hairline border on light surfaces. */
  border: 'rgba(0,0,0,0.08)',
  /** Secondary / supporting text on a light page. */
  ink2: '#5A655C',
  /** The cup hero tile (solid black). */
  cup: CUP_TILE,
};

/**
 * Per-pack light palettes, keyed by pack id (the single source of truth). `accent` is the pack's
 * signature colour (buttons, ticks, active state); `bg` is the page ground; `ink` is the primary
 * text; `ctaInk` is a deep ink chosen to read on the accent button; `premium` flags the top pack.
 * The chip fill is derived (a ~12% tint of the accent on the page bg) in {@link planLight}.
 * @type {Record<string, { accent: string, bg: string, ink: string, ctaInk: string, accentSoft?: string, premium?: boolean }>}
 */
export const PACK_LIGHT = {
  'daily-wellness': {
    accent: '#CDF56A',
    bg: '#F3F5EF',
    ink: '#16281D',
    ctaInk: '#0C1A0C',
  },
  'immunity-antioxidant': {
    accent: '#F2C14E',
    bg: '#F6F2EA',
    ink: '#3A2410',
    ctaInk: '#2A1808',
  },
  'diabetic-wellness': {
    accent: '#8CDAE4',
    bg: '#EEF4F5',
    ink: '#0E2A33',
    ctaInk: '#072029',
  },
  'ultimate-wellness': {
    accent: '#E6B84D',
    accentSoft: '#F2D27E',
    bg: '#F2F4F0',
    ink: '#16281D',
    ctaInk: '#2A1E06',
    premium: true,
  },
};

/** The default pack when an id is missing or unknown — the entry pack. */
const FALLBACK_ID = 'daily-wellness';

/**
 * The full light token bundle for a pack, keyed by its id. Returns a flat object shaped like a
 * packTint tier so a screen can read one set of names in either mode:
 *   { accent, accentSoft?, bg, ink, ink2, cup, chip, ctaInk, border, surface, premium }
 * `chip` is computed as a ~12% tint of the accent laid over the page bg (a solid hex, so it works
 * as a plain chip fill without a translucent layer).
 *
 * @param {string} [packId]
 */
export function planLight(packId) {
  const id = PACK_LIGHT[packId] ? packId : FALLBACK_ID;
  const base = PACK_LIGHT[id];
  return {
    accent: base.accent,
    accentSoft: base.accentSoft || base.accent,
    bg: base.bg,
    ink: base.ink,
    ink2: LIGHT.ink2,
    cup: LIGHT.cup,
    chip: mix(base.accent, base.bg, 0.14),
    ctaInk: base.ctaInk,
    border: LIGHT.border,
    surface: LIGHT.surface,
    premium: !!base.premium,
    /** Dark-glass sticky bar: near-black ground in the pack's hue; price uses the accent. */
    bar: {
      bg: PACK_BAR[id],
      label: 'rgba(243,245,239,0.62)',
      price: base.accentSoft || base.accent,
    },
    /** Category pill over the cup hero: accent fill, deep ink text. */
    cat: { bg: base.accent, ink: base.ctaInk },
  };
}

/** The light equivalent of packTint's premium concept, keyed by id (Ultimate is the top pack). */
export function isPremiumPack(packId) {
  return !!(PACK_LIGHT[packId] && PACK_LIGHT[packId].premium);
}

export default planLight;
