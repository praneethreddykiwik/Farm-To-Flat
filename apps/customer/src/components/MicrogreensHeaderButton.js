import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { Sprout } from 'lucide-react-native';
import { Pressy } from '../ui';
import { NeonGlow } from '../features/microgreens/NeonGlow';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { env } from '../lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../api/api';

const SIZE = 46;
// Neon-ring palette: a near-black core lit by a glowing lime ring and a brighter lime sprout.
const CORE = '#0A120A';
const RING = '#AEEA2A';
const SPROUT = '#C7F94E';

/**
 * Microgreens entry in the Home header, beside the leaderboard trophy. A weekly subscription is a
 * standing commitment rather than a one-off tap, so it earns its own button — a "neon ring": a
 * near-black core inside a glowing lime ring, with a lime grow-light halo that slowly breathes, so
 * it reads as its own lit thing next to the plain glass trophy and bell. Gated exactly like
 * {@link MicrogreensBanner}: hidden unless the module is build-flagged on AND the household has a
 * pack on sale or a live plan, so the header never shows a dead door. The halo holds still under the
 * OS "Reduce Motion" setting (NeonGlow handles that itself).
 */
export function MicrogreensHeaderButton() {
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const { data } = useSubPlansQuery(undefined, { skip: !env.microgreens });
  const mine = useMySubscriptionsQuery(undefined, { skip: !env.microgreens });

  // Build-flagged off until payment capture ships (phase 2) — never surface the entry.
  if (!env.microgreens) return null;
  const hasPacks = (data?.plans || []).length > 0;
  const activeSub = (mine.data?.subscriptions || []).find(
    (s) => s.status === 'Active' || s.status === 'Paused',
  );
  if (!hasPacks && !activeSub) return null;

  return (
    <Pressy
      onPress={() => router.push('/subscription')}
      haptics="select"
      accessibilityLabel={t('subTitle', lang)}
      accessibilityRole="button"
      style={[styles.btn, styles.halo]}
    >
      {/* Outer grow-light halo — sits behind the core, poking past the ring. */}
      <NeonGlow width={118} height={118} color={RING} style={styles.haloGlow} />
      {/* Inner glow, clipped to the ring so the core reads lit rather than flat black. */}
      <View style={styles.fill} pointerEvents="none">
        <NeonGlow width={64} height={64} color={RING} style={styles.innerGlow} />
      </View>
      <Sprout size={22} color={SPROUT} strokeWidth={2.3} />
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
    backgroundColor: CORE,
    borderWidth: 2,
    borderColor: RING,
  },
  // Lime neon cast around the whole button (iOS shadow; the halo glow carries Android).
  halo: {
    shadowColor: RING,
    shadowOpacity: 0.9,
    shadowRadius: 9,
    shadowOffset: { width: 0, height: 0 },
  },
  haloGlow: { position: 'absolute', top: (SIZE - 118) / 2, left: (SIZE - 118) / 2 },
  // A separate clipped layer so the inner glow stays inside the ring.
  fill: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: SIZE / 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  innerGlow: { position: 'absolute' },
});
