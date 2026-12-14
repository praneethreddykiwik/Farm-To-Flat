/**
 * The voice assistant's mark and its round button.
 *
 * The mark is five upright bars, like a sound level, with a small sprout spark at the corner: "talk
 * to the app", kept apart from the plain microphone in the search field, which only searches.
 * The bars move while the voice panel is open, so the same mark doubles as the listening sign.
 */
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Sparkle } from 'lucide-react-native';
import { Glass, Pressy } from '../ui';
import { colors, radius } from '../theme';
import { useSelector } from 'react-redux';
import { openVoice, useVoiceOpen } from '../lib/voice/listen';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';

/** Bar heights as a share of the mark, left to right. */
const BARS = [0.42, 0.74, 1, 0.86, 0.66];

/**
 * Each bar breathes on its own slow rhythm, always — the mark is alive even at rest. While the
 * panel listens the same bars move quicker and deeper. With "reduce motion" on they stand still.
 */
function Bar({ height, width, color, active, index }) {
  const s = useSharedValue(1);
  const still = useReducedMotion();
  useEffect(() => {
    cancelAnimation(s);
    if (still) {
      s.value = withTiming(1, { duration: 160 });
      return;
    }
    // Idle: 1.4–2.1 s a breath, never all in step. Listening: about 0.4 s, deeper.
    const duration = active ? 360 + index * 40 : 1400 + ((index * 170) % 700);
    const low = active ? 0.4 : 0.62 + (index % 2) * 0.08;
    s.value = withDelay(
      index * (active ? 70 : 220),
      withRepeat(withTiming(low, { duration, easing: Easing.inOut(Easing.sin) }), -1, true),
    );
    return () => cancelAnimation(s);
  }, [active, still, index, s]);
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: s.value }] }));
  return (
    <Animated.View
      style={[{ width, height, borderRadius: width / 2, backgroundColor: color }, style]}
    />
  );
}

/**
 * @param {{ size?: number, tone?: 'light' | 'dark', active?: boolean }} props
 *   size: height of the tallest bar; tone: 'light' sits on a pale button, 'dark' on the tab bar
 */
export function VoiceMark({ size = 20, tone = 'light', active = false }) {
  const bar = Math.max(2.5, Math.round(size * 0.14 * 2) / 2);
  const ink = tone === 'dark' ? colors.sprout : colors.ink;
  const last = tone === 'dark' ? colors.sprout : colors.leaf;
  return (
    <View style={[styles.mark, { height: size, gap: bar * 0.9 }]}>
      {BARS.map((h, i) => (
        <Bar
          key={i}
          index={i}
          height={Math.round(size * h)}
          width={bar}
          color={i === BARS.length - 1 ? last : ink}
          active={active}
        />
      ))}
      <View style={[styles.spark, { left: -size * 0.28, bottom: -size * 0.18 }]}>
        <Sparkle
          size={Math.max(8, size * 0.36)}
          color={tone === 'dark' ? colors.sprout : colors.leaf}
          fill={tone === 'dark' ? colors.sprout : colors.leaf}
          strokeWidth={1.5}
        />
      </View>
    </View>
  );
}

/**
 * The round "talk to Fooducia" button that stands beside the search field.
 * @param {{ size?: number, style?: any }} props
 */
export function VoiceOrb({ size = 52, style }) {
  const open = useVoiceOpen();
  const lang = useSelector(selectLanguage);
  return (
    <Pressy
      onPress={openVoice}
      haptics="tap"
      scale={0.92}
      accessibilityRole="button"
      accessibilityLabel={t('libVoiceOrbA11y', lang)}
      style={style}
    >
      <Glass radius={radius.pill} innerStyle={[styles.orb, { width: size, height: size }]}>
        <VoiceMark size={Math.round(size * 0.42)} active={open} />
      </Glass>
    </Pressy>
  );
}

const styles = StyleSheet.create({
  mark: { flexDirection: 'row', alignItems: 'center' },
  spark: { position: 'absolute' },
  orb: { alignItems: 'center', justifyContent: 'center' },
});
