import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { LinearGradient } from 'expo-linear-gradient';
import { ChevronRight } from 'lucide-react-native';
import { Pressy, Small, Text } from '../ui';
import { colors, radius } from '../theme';
import { MicrogreensMark } from '../features/microgreens/MicrogreensLogo';
import { DARK, NEON } from '../features/microgreens/dark';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';
import { env } from '../lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../api/api';

/**
 * Home-screen entry to the microgreens weekly subscription. Hidden until the owner has at least one
 * pack on sale (customerPacks() is empty when the module isn't set up / not offered here), so Home
 * never shows a dead door. It always opens the pack list, which carries a shortcut to "Your
 * subscription" at the top when the household already holds a plan — so the catalog stays reachable
 * after subscribing. When they hold a plan the subtitle shows its status rather than the rhythm.
 * @param {{ style?: any }} props
 */
export function MicrogreensBanner({ style }) {
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const { data } = useSubPlansQuery(undefined, { skip: !env.microgreens });
  const mine = useMySubscriptionsQuery(undefined, { skip: !env.microgreens });
  const hasPacks = (data?.plans || []).length > 0;
  const activeSub = (mine.data?.subscriptions || []).find(
    (s) => s.status === 'Active' || s.status === 'Paused',
  );
  // The module is build-flagged off until payment capture ships (phase 2) — never show the entry.
  if (!env.microgreens) return null;
  // Show if the module is live for this household, OR they already hold a plan to manage.
  if (!hasPacks && !activeSub) return null;

  const toManage = !!activeSub;
  return (
    <View style={style}>
      <Pressy onPress={() => router.push('/subscription')} haptics="soft" scale={0.99}>
        {/* A dark "neon greenhouse" slab — deliberately unlike the light Home cards, so the
            microgreens door reads as its own premium world at a glance. */}
        <View style={styles.card}>
          <LinearGradient
            colors={NEON.sheen}
            start={{ x: 0, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.row}>
            <View style={styles.iconWrap}>
              <MicrogreensMark size={26} stem={colors.leafDeep} leaf={DARK.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Text variant="bodyMedium" color={DARK.text}>
                {t('subTitle', lang)}
              </Text>
              <Small numberOfLines={1} style={{ marginTop: 2, color: DARK.muted }}>
                {toManage
                  ? `${activeSub.planName} · ${t(activeSub.status === 'Paused' ? 'subStatusPaused' : 'subStatusActive', lang)}`
                  : t('subRhythm', lang)}
              </Small>
            </View>
            <ChevronRight size={20} color={DARK.faint} />
          </View>
        </View>
      </Pressy>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.xl,
    backgroundColor: DARK.bg2,
    borderWidth: 1,
    borderColor: NEON.edgeSoft,
    overflow: 'hidden',
    // A soft lime grow-light glow so the dark slab lifts off the page.
    shadowColor: colors.sprout,
    shadowOpacity: 0.3,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: DARK.chip,
    borderWidth: 1,
    borderColor: NEON.edgeSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
