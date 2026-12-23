/**
 * Microgreens runs as a dark mode of the app — night surfaces, light type, the sprout accent — so
 * it reads as its own place without a second design language. These are the text/line colours that
 * sit on the night background (the backgrounds themselves come from Ambient variant="night" and
 * Glass tone="dark"); every microgreens screen pulls from here so they stay in step.
 */
export const DARK = {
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
