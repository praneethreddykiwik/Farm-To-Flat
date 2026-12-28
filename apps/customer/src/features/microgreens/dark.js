/**
 * Microgreens palette. The module runs as a LIGHT surface now — the same "linen and leaf" canvas as
 * the rest of the app, so it reads as part of Fooducia rather than a separate dark world. These are
 * the text/line/chip colours that sit on the light canvas; the backgrounds themselves come from
 * Ambient variant="canvas" and Glass (light tone). Every microgreens screen pulls from here so they
 * stay in step.
 *
 * The export is still named `DARK` for historical reasons (the module was briefly a dark theme) —
 * the values are light. Kept as one import across every subscription screen; renaming is a separate
 * mechanical cleanup, not worth the churn here.
 */
export const DARK = {
  /** The canvas the microgreens flow sits on (pairs with Ambient variant="canvas"). */
  bg: '#F3F5EF',
  /** A raised surface: banners, art placeholders, image backdrops. */
  bg2: '#E7ECE2',
  /** A card surface (white) for bento tiles and pass stubs. */
  card: '#FFFFFF',
  /** Primary text on the light canvas. */
  text: '#0E1B14',
  /** Secondary / supporting text. */
  muted: '#3D4B43',
  /** Faint captions, placeholders. */
  faint: '#7C8781',
  /** Hairline dividers on light surfaces. */
  hair: 'rgba(14,27,20,0.08)',
  /** The leaf accent for prices, icons, the active state — deep enough to read on white. */
  accent: '#135A37',
  /** A quiet leaf-tinted chip fill. */
  chip: '#DDF0E4',
};

/**
 * Soft leaf accents layered over the light base: a faint tinted edge, a gentle top sheen, and a
 * light depth wash (see {@link NeonGlow}, now a soft halo rather than a grow-light). Gives the
 * microgreens surfaces a touch of depth without a second design language. The gradient stops are
 * tuples so they satisfy expo-linear-gradient's `colors` (which needs at least two).
 *
 * @type {{ edge: string, edgeSoft: string, sheen: [string, string, string], deep: [string, string] }}
 */
export const NEON = {
  /** A leaf hairline for a card that should read as a touch lifted. */
  edge: 'rgba(19,90,55,0.28)',
  /** A softer leaf edge for ordinary cards. */
  edgeSoft: 'rgba(19,90,55,0.14)',
  /** A gentle top-to-nothing white sheen laid over a light card. */
  sheen: ['rgba(255,255,255,0.65)', 'rgba(255,255,255,0.18)', 'rgba(255,255,255,0)'],
  /** A faint leaf wash under a card, for layered depth. */
  deep: ['rgba(19,90,55,0.0)', 'rgba(19,90,55,0.05)'],
};
