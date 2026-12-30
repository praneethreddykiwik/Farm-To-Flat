import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { G, Path, Rect } from 'react-native-svg';

/**
 * Microgreens brand logo — the Fooducia identity used across the microgreens surfaces (the owner
 * chose the Fooducia wordmark over a standalone microgreens mark, to match the design artifact).
 *
 * Two pieces, both pure react-native-svg so they ship over the air and stay crisp at any size:
 *  - MicrogreensMark — the leaf glyph (a single upright leaf), the small mark for the Home
 *    header-button ring and the banner tile. Must read at size=22.
 *  - FooduciaWordmark — the "fooducia" wordmark (the exact brand lettering from the artifact),
 *    drawn from its 9 glyph paths + the dotless-i rect on a 960×208 viewBox.
 *
 * `MicrogreensLogo variant="lockup"` sets the leaf beside the wordmark (the artifact's banner
 * lockup), with an optional tagline rendered by the caller.
 *
 * Tones:
 *  - limeOnDark  — leaf in brand lime (#CDF56A), wordmark in off-white (#F3F5EF), for black cup
 *    tiles / night chrome.
 *  - inkOnLight  — leaf + wordmark in the brand forest green (#05472F), for light surfaces.
 *  - mono        — a single `color` for both, for one-colour contexts.
 */

export const LOGO_PAINT = {
  limeOnDark: '#CDF56A',
  inkOnLight: '#05472F',
};

/** Wordmark colour per tone (reads against that tone's ground). */
const WORDMARK_INK = {
  limeOnDark: '#F3F5EF',
  inkOnLight: '#05472F',
};

/** The leaf-glyph path, on a 24×24 box (the artifact's banner/cart leaf). */
const LEAF_D = 'M12 20C7 18 4 12 4 6c6 1 9 6 8 14Z';

/** The "fooducia" wordmark glyph paths (f o o d u c · a), on viewBox "20 396 960 208". */
const WORDMARK_PATHS = [
  'M174,423.51A20.08,20.08,0,0,1,154,443.57h-31a24.55,24.55,0,0,0-24.56,24.56v2.95H119.7a18.59,18.59,0,1,1,0,37.17H98.38v65.23c0,12.32-9.64,22.88-21.94,23.13a22.38,22.38,0,0,1-22.79-22.38v-66h-9.6a18.59,18.59,0,1,1,0-37.17h9.6v-4.53a63.15,63.15,0,0,1,63.27-63.16l37,.06A20,20,0,0,1,174,423.51Z',
  'M255.54,560.89l-.19.27c-2.08,2.83-21,27.1-58.89,23.08-14.05-1.49-25.62-6.43-34.32-13.36-13.79-10.94-20.48-26.89-18.64-42.22,2.49-20.81,25.33-43,59.68-28.5,0,0-15.36,10.63-18.41,24.29a19.92,19.92,0,0,0,2.61,15.38C199.78,560,219.51,548,219.51,548L255,560.7Z',
  'M151.34,502.09s51.84-34.41,89.22,19l29.93-27.63S245.87,465,221.81,462.2C189.8,458.47,164.15,475.14,151.34,502.09Z',
  'M378.43,557.94S331.33,587,294,533.65L264,563.16s17.25,21.72,41.15,25.6C334.56,593.53,364,587.52,378.43,557.94Z',
  'M370,558.72c-28.78,8.06-41.78-4.93-41.78-4.93,13.17-7.69,20.44-16.63,23.62-25,5.42-14.21-.89-26.74-10-28.6a13.78,13.78,0,0,0-4-.23c-15.94,1-37.26,25.14-66,49.4-28.55,24.11-40.23,33.22-63.59,35.85s-40.61-11.52-40.61-11.52,19,6.86,71.34-44.3c1.6-1.54,3.24-3.18,4.91-4.85,52.51-52.86,80.8-76.63,120.75-57.23a45.8,45.8,0,0,1,18.46,16.24C400.71,510.25,391.32,552.74,370,558.72Z',
  'M518.88,422.66A21,21,0,0,0,483,437.53v28.32a67.83,67.83,0,0,0-24.58-4.57c-36.83,0-66.67,29.11-66.67,65s29.84,65,66.67,65c31.34,0,57.64-21.12,64.76-49.55a62.74,62.74,0,0,0,1.92-15.47V437.53A20.92,20.92,0,0,0,518.88,422.66ZM456.73,555.37a29.07,29.07,0,1,1,29.06-29A29.07,29.07,0,0,1,456.73,555.37Z',
  'M659.55,483.58V535c0,.66,0,1.34,0,2-1.24,29.32-29.75,52.78-64.76,52.78S531.26,566.35,530,537c0-.66,0-1.34,0-2V483.58a21.05,21.05,0,0,1,42.1,0V537s.32,17.56,22.73,17.57c22,0,22.64-17.57,22.64-17.57V483.58a21.05,21.05,0,1,1,42.1,0Z',
  'M766.85,582.09A65.77,65.77,0,1,1,766,471.35a18.55,18.55,0,0,1,3,28.76h0a18.47,18.47,0,0,1-22.89,2.66,28.51,28.51,0,0,0-16.5-4.37,28.61,28.61,0,0,0,1.25,57.2,28.51,28.51,0,0,0,15.88-4.8,18.35,18.35,0,0,1,22,1.52h0A18.61,18.61,0,0,1,766.85,582.09Z',
  'M957.53,486.53c-17.31-18.2-48.32-25.4-71.51-20.92h0a62.68,62.68,0,1,0,48.12,110.9,20.88,20.88,0,0,0,40.41-7.4V537S974.85,504.73,957.53,486.53Zm-57.34,69.71a28.66,28.66,0,1,1,28.66-28.66A28.65,28.65,0,0,1,900.19,556.24Z',
];

/**
 * The leaf glyph alone.
 * @param {{ size?: number, tone?: 'limeOnDark'|'inkOnLight'|'mono', color?: string, style?: any,
 *   title?: string }} props
 */
export function MicrogreensMark({ size = 64, tone = 'limeOnDark', color, style, title }) {
  const paint = tone === 'mono' ? color || 'currentColor' : LOGO_PAINT[tone] || LOGO_PAINT.limeOnDark;
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      color={tone === 'mono' ? color : undefined}
      style={style}
      accessibilityRole="image"
      accessibilityLabel={title}
    >
      <Path d={LEAF_D} fill={paint} />
    </Svg>
  );
}

/**
 * The "fooducia" wordmark. Width is driven; height follows the 960:208 aspect.
 * @param {{ width?: number, tone?: 'limeOnDark'|'inkOnLight'|'mono', color?: string, style?: any,
 *   title?: string }} props
 */
export function FooduciaWordmark({ width = 110, tone = 'inkOnLight', color, style, title = 'fooducia' }) {
  const ink = tone === 'mono' ? color || '#05472F' : WORDMARK_INK[tone] || WORDMARK_INK.inkOnLight;
  const height = Math.round(width * (208 / 960));
  return (
    <Svg
      width={width}
      height={height}
      viewBox="20 396 960 208"
      style={style}
      accessibilityRole="image"
      accessibilityLabel={title}
    >
      <G fill={ink}>
        {WORDMARK_PATHS.map((d, i) => (
          <Path key={i} d={d} />
        ))}
        <Rect x={782.79} y={463.19} width={41.77} height={128.77} rx={11.1} />
      </G>
    </Svg>
  );
}

/**
 * The brand logo. `variant="mark"` is the leaf glyph alone; `variant="lockup"` sets the leaf beside
 * the Fooducia wordmark. A `tagline` is left to the caller (the landing hero renders its own
 * i18n copy beneath); kept in the signature for source-compatibility with earlier callers.
 *
 * @param {{ size?: number, variant?: 'mark'|'lockup', tone?: 'limeOnDark'|'inkOnLight'|'mono',
 *   color?: string, style?: any, title?: string }} props
 */
export function MicrogreensLogo({
  size = 64,
  variant = 'mark',
  tone = 'limeOnDark',
  color,
  style,
  title = 'Fooducia microgreens',
}) {
  if (variant !== 'lockup') {
    return <MicrogreensMark size={size} tone={tone} color={color} style={style} title={title} />;
  }
  return (
    <View style={[styles.lockup, { gap: size * 0.28 }, style]}>
      <MicrogreensMark size={size} tone={tone} color={color} title={title} />
      <FooduciaWordmark width={size * 1.7} tone={tone} color={color} />
    </View>
  );
}

const styles = StyleSheet.create({
  lockup: { flexDirection: 'row', alignItems: 'center' },
});

export default MicrogreensLogo;
