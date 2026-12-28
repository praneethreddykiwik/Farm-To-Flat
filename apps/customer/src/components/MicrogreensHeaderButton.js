import React from 'react';
import { StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { Pressy } from '../ui';
import { MicrogreensMark } from '../features/microgreens/MicrogreensLogo';
import { colors } from '../theme';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { env } from '../lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../api/api';

const SIZE = 46;
// Light leaf button: a soft leaf-tinted core inside a leaf ring, with the leaf-M mark in deep leaf.
const CORE = '#E8F4EC';
const RING = colors.leaf;
const MARK_STEM = colors.leafDeep;
const MARK_LEAF = colors.leaf;

/**
 * Microgreens entry in the Home header, beside the leaderboard trophy. A weekly subscription is a
 * standing commitment rather than a one-off tap, so it earns its own button — a soft leaf disc with
 * a leaf ring and the leaf-M mark, so it reads as its own thing next to the plain glass trophy and
 * bell while sitting in the app's light "linen and leaf" palette. Gated exactly like
 * {@link MicrogreensBanner}: hidden unless the module is build-flagged on AND the household has a
 * pack on sale or a live plan, so the header never shows a dead door.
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
      <MicrogreensMark size={26} stem={MARK_STEM} leaf={MARK_LEAF} />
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
    borderWidth: 1.5,
    borderColor: RING,
  },
  // A soft leaf lift so the disc reads as its own thing next to the glass chrome.
  halo: {
    shadowColor: colors.leaf,
    shadowOpacity: 0.28,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
});
