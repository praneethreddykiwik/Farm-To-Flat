import React, { useEffect, useId } from 'react';
import { useSelector } from 'react-redux';
import Svg, { Defs, Ellipse, RadialGradient, Stop } from 'react-native-svg';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { selectReducedMotion } from '../ui/uiSlice';
import { lowEnd } from '../../lib/deviceTier';
import { colors } from '../../theme';

/**
 * A soft leaf halo that slowly breathes — a gentle tinted glow behind the microgreens hero and
 * headers. On the light module it reads as a faint wash of the pack's colour, not a grow-light. Pure
 * SVG + a native-driven opacity/scale pulse, so it ships over the air and costs nothing on the JS
 * thread. Held still under "reduce motion" and on phones we go easy on.
 *
 * @param {{ width?: number, height?: number, color?: string, style?: any }} props
 */
export function NeonGlow({ width = 340, height = 240, color = colors.leaf, style }) {
  const reduced = useSelector(selectReducedMotion);
  const still = reduced || lowEnd;
  const t = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    if (still) {
      t.value = 1;
      return;
    }
    t.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 2800, easing: Easing.inOut(Easing.sin) }),
        withTiming(0, { duration: 2800, easing: Easing.inOut(Easing.sin) }),
      ),
      -1,
    );
  }, [still, t]);

  const aStyle = useAnimatedStyle(() => ({
    opacity: 0.32 + t.value * 0.22,
    transform: [{ scale: 0.94 + t.value * 0.13 }],
  }));

  // Unique per instance so two glows on one screen don't share (and clobber) a gradient id.
  const gid = `mgGlow${useId()}`.replace(/:/g, '');
  return (
    <Animated.View pointerEvents="none" style={[style, aStyle]}>
      <Svg width={width} height={height}>
        <Defs>
          <RadialGradient id={gid} cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor={color} stopOpacity="0.38" />
            <Stop offset="48%" stopColor={color} stopOpacity="0.12" />
            <Stop offset="100%" stopColor={color} stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Ellipse
          cx={width / 2}
          cy={height / 2}
          rx={width / 2}
          ry={height / 2}
          fill={`url(#${gid})`}
        />
      </Svg>
    </Animated.View>
  );
}
