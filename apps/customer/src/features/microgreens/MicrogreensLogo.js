import React from 'react';
import { Text, View } from 'react-native';
import Svg, { G, Path, Circle } from 'react-native-svg';
import { colors, fonts } from '../../theme';

/**
 * The microgreens brand mark — a "leaf-M" monogram: two sprout stems rise as the outer legs of an
 * M, each topped by a cotyledon leaf, with the M's inner valley dipping to a single seed. It reads
 * as both a letter and a tray of seedlings, so it works as the section's logo and shrinks cleanly
 * into the 46px neon-ring header button. Pure SVG (no raster asset) so it ships over the air and
 * scales crisply, matching {@link MicrogreenArt} / {@link NeonGlow}.
 *
 * Colours come from props so one mark serves every surface: lime on the near-black microgreens
 * screens, a deeper leaf-green on a light tile. `mono` draws the whole mark in a single colour (the
 * stroke colour) for a flat chip or a disabled state. All geometry lives in a 48×48 viewBox, so the
 * stroke and seed scale with `size` automatically.
 *
 * @param {{ size?: number, stem?: string, leaf?: string, mono?: boolean, style?: any }} props
 *   `stem` — the stems + the M's valley stroke. `leaf` — the two cotyledon leaves + the seed.
 */
export function MicrogreensMark({ size = 24, stem, leaf, mono = false, style }) {
  const strokeColor = stem || colors.leafDeep || '#135A37';
  const leafColor = mono ? strokeColor : leaf || colors.leaf || '#1E7A4C';

  return (
    <Svg width={size} height={size} viewBox="0 0 48 48" style={style}>
      {/* leaves first so the stems/valley stroke reads over their base */}
      <Path d="M15 21 C10 20 6 13 8 7 C13 10 16 16 15 21 Z" fill={leafColor} />
      <Path d="M33 21 C38 20 42 13 40 7 C35 10 32 16 33 21 Z" fill={leafColor} />
      <Circle cx="24" cy="32" r="2.3" fill={leafColor} />
      <G
        fill="none"
        stroke={strokeColor}
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {/* left + right stems — the M's outer legs */}
        <Path d="M15 40 Q14 30 15 20" />
        <Path d="M33 40 Q34 30 33 20" />
        {/* the M's inner valley */}
        <Path d="M15 20 L24 30 L33 20" />
      </G>
    </Svg>
  );
}

/**
 * The full brand lockup — the leaf-M mark beside the "MicroVibe / by Fooducia" wordmark — for the
 * subscription landing hero and the Home banner. The wordmark is the app's serif display face, so it
 * sits in the same voice as the rest of Fooducia. `color` is the wordmark colour (deep ink on the
 * light surface by default); pass a light colour + brighter `stem`/`leaf` on a dark surface.
 *
 * @param {{ size?: number, stem?: string, leaf?: string, color?: string, sub?: string,
 *   tagline?: boolean, style?: any }} props  `size` is the mark's edge in px; the wordmark scales to it.
 */
export function MicrogreensLockup({ size = 34, stem, leaf, color, sub, tagline = true, style }) {
  const word = color || colors.ink || '#0E1B14';
  const subColor = sub || colors.ink3 || '#7C8781';
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: size * 0.32 }, style]}>
      <MicrogreensMark size={size} stem={stem} leaf={leaf} />
      <View>
        <Text
          style={{
            fontFamily: fonts.displayBold,
            fontSize: size * 0.64,
            color: word,
            letterSpacing: -0.4,
          }}
        >
          MicroVibe
        </Text>
        {tagline ? (
          <Text
            style={{
              fontFamily: fonts.bodyMedium,
              fontSize: size * 0.3,
              color: subColor,
              marginTop: -1,
              letterSpacing: 0.4,
            }}
          >
            by Fooducia
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export default MicrogreensMark;
