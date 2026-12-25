/**
 * Microgreens runs as a dark mode of the app — night surfaces, light type, the sprout accent — so
 * it reads as its own place without a second design language. These are the text/line colours that
 * sit on the night background (the backgrounds themselves come from Ambient variant="night" and
 * Glass tone="dark"); every microgreens screen pulls from here so they stay in step.
 */
export const DARK = {
  /** The total-black ground the microgreens flow sits on (pairs with Ambient variant="noir"). */
  bg: '#050705',
  /** A raised near-black well: banners, art placeholders, image backdrops. */
  bg2: '#0C120C',
  /** A card surface a touch above the ground, for bento tiles and pass stubs. */
  card: '#111811',
  /** Primary text on night. */
  text: '#F3F5EF',
  /** Secondary / supporting text. */
  muted: 'rgba(243,245,239,0.62)',
  /** Faint captions, placeholders. */
  faint: 'rgba(243,245,239,0.45)',
  /** Hairline dividers on dark surfaces. */
  hair: 'rgba(243,245,239,0.12)',
  /** The lime accent (same sprout token), for prices, icons, the active state. */
  accent: '#CDF56A',
  /** A quiet sprout-tinted chip fill. */
  chip: 'rgba(205,245,106,0.14)',
};

/**
 * The "neon greenhouse" accents layered over the dark base: lit lime edges, a glass top-sheen, and
 * the breathing grow-light glow (see {@link NeonGlow}). Used to give the microgreens surfaces depth
 * and a premium, alive feel without changing the palette. The gradient stops are tuples so they
 * satisfy expo-linear-gradient's `colors` (which needs at least two).
 *
 * @type {{ edge: string, edgeSoft: string, sheen: [string, string, string], deep: [string, string] }}
 */
export const NEON = {
  /** A lit lime hairline for glass that should read as glowing. */
  edge: 'rgba(205,245,106,0.38)',
  /** A softer lime edge for ordinary cards. */
  edgeSoft: 'rgba(205,245,106,0.16)',
  /** Top-to-nothing white sheen laid over a dark glass card so light rakes across it. */
  sheen: ['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.02)', 'rgba(255,255,255,0)'],
  /** A deeper forest base gradient under a card, for layered depth. */
  deep: ['rgba(10,22,15,0.0)', 'rgba(6,14,9,0.35)'],
};
