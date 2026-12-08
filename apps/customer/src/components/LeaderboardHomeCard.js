import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ChevronRight, Trophy, X } from 'lucide-react-native';
import { Glass, Pressy, Small, Text } from '../ui';
import { useGetLeaderboardQuery } from '../api/api';
import { selectLanguage, showToast } from '../features/ui/uiSlice';
import { KV_KEYS, kv } from '../lib/kv';
import { clamp01 } from '../lib/leaderboard';
import { t } from '../lib/i18n';
import { colors, radius } from '../theme';

// ── "hide this card" — shared between Home and the switch in Profile ───────────
const listeners = new Set();
const readHidden = () => kv.getString(KV_KEYS.leaderboardCardHidden) === '1';
export function setLeaderboardCardHidden(hidden) {
  if (hidden) kv.setString(KV_KEYS.leaderboardCardHidden, '1');
  else kv.remove(KV_KEYS.leaderboardCardHidden);
  listeners.forEach((fn) => fn(hidden));
}
export function useLeaderboardCardHidden() {
  const [hidden, setHidden] = useState(readHidden);
  useEffect(() => {
    listeners.add(setHidden);
    return () => {
      listeners.delete(setHidden);
    };
  }, []);
  return hidden;
}

/**
 * "Your community this month" on Home (Leaderboard Strategy v4: "a card on the home screen…
 * opening the full board"). Locked: how many households until it opens. Open: the household's
 * place on Most orders. Closable — and switched back on from Profile.
 * @param {{ style?: any }} props
 */
export function LeaderboardHomeCard({ style }) {
  const lang = useSelector(selectLanguage);
  const router = useRouter();
  const dispatch = useDispatch();
  const hidden = useLeaderboardCardHidden();
  const { data } = useGetLeaderboardQuery(undefined, { skip: hidden });
  if (hidden || !data || data.enabled === false || !data.community || !data.status) return null;
  const s = data.status;
  const rank = data.boards?.orders?.month?.me?.rank;
  const line = !s.unlocked
    ? t('lbHomeCardLocked', lang, { count: s.households, total: s.unlockAt, n: s.remaining })
    : rank
      ? t('lbHomeCardRank', lang, { rank })
      : t('lbHomeCardUnranked', lang);
  const share = s.unlocked ? 1 : clamp01(s.households / s.unlockAt);
  return (
    <Animated.View entering={FadeInDown.duration(320)} style={style}>
      <Pressy
        onPress={() => router.push('/leaderboard')}
        haptics="soft"
        scale={0.985}
        accessibilityRole="button"
        accessibilityLabel={`${t('lbHomeCardTitle', lang)}. ${line}`}
      >
        <Glass radius={radius.lg} innerStyle={styles.row}>
          <View style={styles.icon}>
            <Trophy size={18} color={colors.leafDeep} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="smallMedium">{t('lbHomeCardTitle', lang)}</Text>
            <Small muted numberOfLines={2}>
              {line}
            </Small>
            {!s.unlocked ? (
              <View style={styles.bar}>
                <View style={[styles.fill, { width: `${Math.round(share * 100)}%` }]} />
              </View>
            ) : null}
          </View>
          <ChevronRight size={18} color={colors.ink3} />
          <Pressy
            onPress={() => {
              setLeaderboardCardHidden(true);
              dispatch(showToast({ title: t('lbCardHidden', lang) }));
            }}
            haptics="select"
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('lbHideCard', lang)}
          >
            <X size={16} color={colors.ink3} />
          </Pressy>
        </Glass>
      </Pressy>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  icon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bar: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.canvasDeep,
    overflow: 'hidden',
    marginTop: 6,
  },
  fill: { height: 6, borderRadius: 3, backgroundColor: colors.sproutDeep },
});
