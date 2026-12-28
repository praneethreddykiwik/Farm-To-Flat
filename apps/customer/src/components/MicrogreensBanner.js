import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { ChevronRight } from 'lucide-react-native';
import { Glass, Pressy, Small, Text } from '../ui';
import { colors, radius } from '../theme';
import { MicrogreensMark } from '../features/microgreens/MicrogreensLogo';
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
        <Glass radius={radius.xl} innerStyle={styles.inner}>
          <View style={styles.iconWrap}>
            <MicrogreensMark size={26} stem={colors.leafDeep} leaf={colors.sprout || colors.leaf} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium">{t('subTitle', lang)}</Text>
            <Small muted numberOfLines={1} style={{ marginTop: 2 }}>
              {toManage
                ? `${activeSub.planName} · ${t(activeSub.status === 'Paused' ? 'subStatusPaused' : 'subStatusActive', lang)}`
                : t('subRhythm', lang)}
            </Small>
          </View>
          <ChevronRight size={20} color={colors.ink} style={{ opacity: 0.4 }} />
        </Glass>
      </Pressy>
    </View>
  );
}

const styles = StyleSheet.create({
  inner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    backgroundColor: 'rgba(166,227,192,0.16)',
  },
  iconWrap: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
