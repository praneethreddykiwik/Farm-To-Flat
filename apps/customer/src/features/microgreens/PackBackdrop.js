import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';
import { useSelector } from 'react-redux';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { selectReducedMotion } from '../ui/uiSlice';
import { lowEnd } from '../../lib/deviceTier';

/**
 * Per-pack living background for the microgreens browse carousel. Each tier gets its OWN quiet motif
 * drifting over its colour wash — so the four packs don't just change colour, each one feels like a
 * different world:
 *   verdant → leaves drifting up and swaying
 *   aqua    → ripples spreading + bubbles rising
 *   violet  → sparkles twinkling
 *   gold    → motes floating up with a slow shimmer sweep
 *
 * The whole layer crossfades with the swipe (opacity tracks how centred this pack is, off `scrollX`),
 * so one motif fades out as the next fades in. Pure View/SVG transforms animated on the UI thread, so
 * it ships over the air and costs nothing on the JS thread. Held still under "reduce motion" and on
 * phones we go easy on — the shapes stay, they just don't move.
 *
 * @param {{ kind?: string, color?: string, scrollX: any, index: number, snap: number }} props
 */
export function PackBackdrop({ kind = 'verdant', color = '#9FD1AE', scrollX, index, snap }) {
  const reduced = useSelector(selectReducedMotion);
  const still = reduced || lowEnd;

  // This pack's layer is fully present when its card is centred and gone by the time a neighbour is.
  const wrap = useAnimatedStyle(() => {
    'worklet';
    const o = interpolate(Math.abs(scrollX.value - index * snap), [0, snap], [1, 0], 'clamp');
    return { opacity: o };
  });

  return (
    <Animated.View style={[StyleSheet.absoluteFill, wrap]} pointerEvents="none">
      <Motif kind={kind} color={color} still={still} />
    </Animated.View>
  );
}

/** Picks the motif for a tier. */
function Motif({ kind, color, still }) {
  if (kind === 'aqua') return <Aqua color={color} still={still} />;
  if (kind === 'violet') return <Violet color={color} still={still} />;
  if (kind === 'gold') return <Gold color={color} still={still} />;
  return <Verdant color={color} still={still} />;
}

/** A 0→1→0 breathing loop on the UI thread; a steady mid value when motion is off. */
function useLoop(dur, delay, still) {
  const v = useSharedValue(still ? 0.5 : 0);
  useEffect(() => {
    if (still) {
      v.value = 0.5;
      return;
    }
    v.value = withDelay(
      delay,
      withRepeat(
        withSequence(
          withTiming(1, { duration: dur, easing: Easing.inOut(Easing.sin) }),
          withTiming(0, { duration: dur, easing: Easing.inOut(Easing.sin) }),
        ),
        -1,
      ),
    );
  }, [dur, delay, still, v]);
  return v;
}

/** A 0→1 sawtooth loop (resets, doesn't reverse) for things that travel one way then repeat. */
function useRise(dur, delay, still) {
  const v = useSharedValue(still ? 0.4 : 0);
  useEffect(() => {
    if (still) {
      v.value = 0.4;
      return;
    }
    v.value = withDelay(delay, withRepeat(withTiming(1, { duration: dur, easing: Easing.linear }), -1));
  }, [dur, delay, still, v]);
  return v;
}

const LEAF = 'M12 2 C7 6 6 13 12 22 C18 13 17 6 12 2 Z';
const STAR = 'M12 1 L13.6 9.2 L22 12 L13.6 14.8 L12 23 L10.4 14.8 L2 12 L10.4 9.2 Z';

// ---- Verdant: leaves drifting up and swaying ---------------------------------------------------
const LEAVES = [
  { l: 12, t: 68, s: 28, dur: 3200, delay: 0, drift: 12 },
  { l: 31, t: 52, s: 18, dur: 3900, delay: 700, drift: 9 },
  { l: 52, t: 70, s: 23, dur: 3000, delay: 1300, drift: 13 },
  { l: 70, t: 58, s: 16, dur: 4300, delay: 400, drift: 8 },
  { l: 84, t: 72, s: 25, dur: 3500, delay: 1000, drift: 12 },
  { l: 43, t: 44, s: 14, dur: 4700, delay: 1700, drift: 7 },
];
function Verdant({ color, still }) {
  return (
    <View style={StyleSheet.absoluteFill}>
      {LEAVES.map((p, i) => (
        <Leaf key={i} {...p} color={color} still={still} />
      ))}
    </View>
  );
}
function Leaf({ l, t, s, dur, delay, drift, color, still }) {
  const v = useLoop(dur, delay, still);
  const a = useAnimatedStyle(() => {
    'worklet';
    return {
      transform: /** @type {any} */ ([
        { translateY: (0.5 - v.value) * 34 },
        { translateX: Math.sin(v.value * Math.PI * 2) * drift },
        { rotate: `${(v.value - 0.5) * 34}deg` },
      ]),
      opacity: 0.16 + v.value * 0.2,
    };
  });
  return (
    <Animated.View style={[{ position: 'absolute', left: `${l}%`, top: `${t}%` }, a]}>
      <Svg width={s} height={s} viewBox="0 0 24 24">
        <Path d={LEAF} fill={color} />
      </Svg>
    </Animated.View>
  );
}

// ---- Aqua: ripples spreading + bubbles rising --------------------------------------------------
const RIPPLES = [
  { l: 26, t: 56, max: 130, dur: 4200, delay: 0 },
  { l: 68, t: 64, max: 160, dur: 4900, delay: 1500 },
  { l: 48, t: 48, max: 108, dur: 4000, delay: 2700 },
];
const BUBBLES = [
  { l: 20, t: 74, s: 11, dur: 3600, delay: 200, drift: 7 },
  { l: 40, t: 80, s: 7, dur: 4300, delay: 1000, drift: 5 },
  { l: 62, t: 76, s: 13, dur: 3900, delay: 600, drift: 8 },
  { l: 80, t: 82, s: 8, dur: 4500, delay: 1700, drift: 6 },
];
function Aqua({ color, still }) {
  return (
    <View style={StyleSheet.absoluteFill}>
      {RIPPLES.map((p, i) => (
        <Ripple key={`r${i}`} {...p} color={color} still={still} />
      ))}
      {BUBBLES.map((p, i) => (
        <Bubble key={`b${i}`} {...p} color={color} still={still} />
      ))}
    </View>
  );
}
function Ripple({ l, t, max, dur, delay, color, still }) {
  const v = useRise(dur, delay, still);
  const a = useAnimatedStyle(() => {
    'worklet';
    const scale = 0.2 + v.value * 1;
    return { transform: [{ scale }], opacity: (1 - v.value) * 0.42 };
  });
  return (
    <Animated.View
      style={[
        {
          position: 'absolute',
          left: `${l}%`,
          top: `${t}%`,
          width: max,
          height: max,
          marginLeft: -max / 2,
          marginTop: -max / 2,
          borderRadius: max / 2,
          borderWidth: 2,
          borderColor: color,
        },
        a,
      ]}
    />
  );
}
function Bubble({ l, t, s, dur, delay, drift, color, still }) {
  const v = useRise(dur, delay, still);
  const a = useAnimatedStyle(() => {
    'worklet';
    return {
      transform: /** @type {any} */ ([
        { translateY: -v.value * 90 },
        { translateX: Math.sin(v.value * Math.PI * 3) * drift },
      ]),
      opacity: Math.sin(v.value * Math.PI) * 0.5,
    };
  });
  return (
    <Animated.View
      style={[
        {
          position: 'absolute',
          left: `${l}%`,
          top: `${t}%`,
          width: s,
          height: s,
          borderRadius: s / 2,
          borderWidth: 1.5,
          borderColor: color,
        },
        a,
      ]}
    />
  );
}

// ---- Violet: sparkles twinkling ----------------------------------------------------------------
const SPARKS = [
  { l: 16, t: 40, s: 16, dur: 1400, delay: 0 },
  { l: 30, t: 66, s: 11, dur: 1700, delay: 500 },
  { l: 44, t: 50, s: 20, dur: 1500, delay: 1000 },
  { l: 58, t: 72, s: 13, dur: 1900, delay: 300 },
  { l: 72, t: 46, s: 17, dur: 1600, delay: 800 },
  { l: 84, t: 64, s: 10, dur: 1800, delay: 1300 },
  { l: 24, t: 78, s: 9, dur: 2000, delay: 1600 },
  { l: 64, t: 36, s: 12, dur: 1500, delay: 1100 },
  { l: 50, t: 84, s: 14, dur: 1700, delay: 600 },
];
function Violet({ color, still }) {
  return (
    <View style={StyleSheet.absoluteFill}>
      {SPARKS.map((p, i) => (
        <Spark key={i} {...p} color={color} still={still} />
      ))}
    </View>
  );
}
function Spark({ l, t, s, dur, delay, color, still }) {
  const v = useLoop(dur, delay, still);
  const a = useAnimatedStyle(() => {
    'worklet';
    return {
      transform: /** @type {any} */ ([{ scale: 0.5 + v.value * 0.7 }, { rotate: `${v.value * 20}deg` }]),
      opacity: 0.1 + v.value * 0.55,
    };
  });
  return (
    <Animated.View style={[{ position: 'absolute', left: `${l}%`, top: `${t}%` }, a]}>
      <Svg width={s} height={s} viewBox="0 0 24 24">
        <Path d={STAR} fill={color} />
      </Svg>
    </Animated.View>
  );
}

// ---- Gold: motes floating up + a slow shimmer sweep --------------------------------------------
const MOTES = [
  { l: 14, t: 72, s: 7, dur: 5200, delay: 0, drift: 10 },
  { l: 28, t: 80, s: 5, dur: 6000, delay: 900, drift: 8 },
  { l: 42, t: 66, s: 8, dur: 5600, delay: 1800, drift: 12 },
  { l: 56, t: 78, s: 6, dur: 6400, delay: 500, drift: 9 },
  { l: 70, t: 70, s: 7, dur: 5400, delay: 1400, drift: 11 },
  { l: 82, t: 82, s: 5, dur: 6200, delay: 2200, drift: 8 },
  { l: 48, t: 58, s: 6, dur: 5800, delay: 2600, drift: 10 },
];
function Gold({ color, still }) {
  const sweep = useRise(still ? 6000 : 7000, 0, still);
  const shimmer = useAnimatedStyle(() => {
    'worklet';
    return {
      transform: /** @type {any} */ ([
        { translateX: interpolate(sweep.value, [0, 1], [-260, 460]) },
        { rotate: '18deg' },
      ]),
    };
  });
  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[styles.shimmer, shimmer]} pointerEvents="none">
        <LinearGradient
          colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.5)', 'rgba(255,255,255,0)']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          style={StyleSheet.absoluteFill}
        />
      </Animated.View>
      {MOTES.map((p, i) => (
        <Mote key={i} {...p} color={color} still={still} />
      ))}
    </View>
  );
}
function Mote({ l, t, s, dur, delay, drift, color, still }) {
  const v = useRise(dur, delay, still);
  const a = useAnimatedStyle(() => {
    'worklet';
    return {
      transform: /** @type {any} */ ([
        { translateY: -v.value * 120 },
        { translateX: Math.sin(v.value * Math.PI * 2) * drift },
      ]),
      opacity: Math.sin(v.value * Math.PI) * 0.6,
    };
  });
  return (
    <Animated.View
      style={[
        {
          position: 'absolute',
          left: `${l}%`,
          top: `${t}%`,
          width: s,
          height: s,
          borderRadius: s / 2,
          backgroundColor: color,
        },
        a,
      ]}
    />
  );
}

const styles = StyleSheet.create({
  shimmer: { position: 'absolute', top: '20%', left: 0, width: 120, height: '70%' },
});

export default PackBackdrop;
