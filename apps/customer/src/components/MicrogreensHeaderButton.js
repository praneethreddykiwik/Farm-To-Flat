import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { Sprout } from 'lucide-react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { Pressy } from '../ui';
import { colors, shadow } from '../theme';
import { selectLanguage, selectReducedMotion } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { env } from '../lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../api/api';

const SIZE = 46;

/**
 * Microgreens entry in the Home header, beside the leaderboard trophy. A weekly subscription is a
 * standing commitment rather than a one-off tap, so it earns its own bright lime button with a slow
 * shimmer — visibly distinct from the plain glass trophy and bell — instead of living only as an
 * in-feed card that scrolls away. Gated exactly like {@link MicrogreensBanner}: hidden unless the
 * module is build-flagged on AND the household has a pack on sale or a live plan, so the header never
 * shows a dead door. The shimmer stops under the OS "Reduce Motion" setting.
 */
export function MicrogreensHeaderButton() {
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const reduced = useSelector(selectReducedMotion);
  const { data } = useSubPlansQuery(undefined, { skip: !env.microgreens });
  const mine = useMySubscriptionsQuery(undefined, { skip: !env.microgreens });

  const shimmer = useSharedValue(-1);
  useEffect(() => {
    if (reduced) {
      shimmer.value = -1;
      return;
    }
    // One sweep, a pause, then again — a periodic shine, not a constant strobe.
    shimmer.value = withRepeat(
      withDelay(1600, withTiming(1.3, { duration: 1100, easing: Easing.inOut(Easing.quad) })),
      -1,
      false,
    );
  }, [reduced, shimmer]);
  const sheen = useAnimatedStyle(() => ({ transform: [{ translateX: shimmer.value * SIZE }] }));

  // Build-flagged off until payment capture ships (phase 2) — never surface the entry.
  if (!env.microgreens) return null;
  const hasPacks = (data?.plans || []).length > 0;
  const activeSub = (mine.data?.subscriptions || []).find(
    (s) => s.status === 'Active' || s.status === 'Paused',
  );
  if (!hasPacks && !activeSub) return null;

  return (
    <Pressy
      onPress={() => router.push(activeSub ? '/subscription/mine' : '/subscription')}
      haptics="select"
      accessibilityLabel={t('subTitle', lang)}
      accessibilityRole="button"
      style={[styles.btn, shadow.glow]}
    >
      <View style={styles.fill} pointerEvents="none">
        <LinearGradient
          colors={[colors.sprout, colors.sproutDeep]}
          start={{ x: 0.15, y: 0 }}
          end={{ x: 0.85, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        {!reduced ? (
          <Animated.View style={[styles.sheen, sheen]}>
            <LinearGradient
              colors={['rgba(255,255,255,0)', 'rgba(255,255,255,0.75)', 'rgba(255,255,255,0)']}
              start={{ x: 0, y: 0.1 }}
              end={{ x: 1, y: 0.9 }}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
        ) : null}
      </View>
      <Sprout size={22} color={colors.leafDeep} strokeWidth={2.3} />
    </Pressy>
  );
}

const styles = StyleSheet.create({
  btn: {
    width: SIZE,
    height: SIZE,
    borderRadius: SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.55)',
  },
  // A separate clipped layer so the shimmer stays inside the circle without clipping the button's glow.
  fill: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: SIZE / 2,
    overflow: 'hidden',
  },
  sheen: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -SIZE * 0.6,
    width: SIZE * 0.6,
  },
});
