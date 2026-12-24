import React, { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Bell, ChevronRight, Lock, MapPin, Trophy } from 'lucide-react-native';
import { useSelector } from 'react-redux';
import { Glass, Pressy, Small, Text, Title } from '../ui';
import { colors, fonts, radius } from '../theme';
import { greetingFor } from '../lib/dates';
import { useGetLeaderboardQuery, useGetUnreadCountQuery } from '../api/api';
import { selectLanguage } from '../features/ui/uiSlice';
import { t, tMsg } from '../lib/i18n';
import { MicrogreensHeaderButton } from './MicrogreensHeaderButton';

/** @param {{ name?: string|null, address?: any }} props */
export function HomeHeader({ name, address }) {
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const first = (name || '').split(' ')[0];
  // Poll the unread count so the bell badge stays current while the app is open.
  const { data: unread } = useGetUnreadCountQuery(undefined, { pollingInterval: 30000 });
  const count = unread?.count || 0;
  const hello = useGreeting();
  // The community leaderboard (WP-17) sits beside the bell: it is something to look at, like the
  // notifications, not something to buy. A small lock while the community is below the threshold.
  const board = useGetLeaderboardQuery().data;
  const showBoard = !!board && board.enabled !== false && !!board.community;
  const locked = showBoard && !board.status?.unlocked;
  return (
    <View style={styles.wrap}>
      <View style={{ flex: 1 }}>
        <Small muted>
          {tMsg(hello.text, lang)} {hello.emoji}
        </Small>
        <Title style={{ marginTop: 2 }}>
          {first ? t('shopHello', lang, { name: first }) : t('shopHelloThere', lang)}
        </Title>
        <Pressy
          onPress={() => router.push('/profile')}
          haptics="select"
          style={styles.addr}
          accessibilityLabel={t('shopAccountA11y', lang)}
        >
          <MapPin size={13} color={colors.leaf} strokeWidth={2.4} />
          <Text
            variant="small"
            color={colors.leafDeep}
            numberOfLines={1}
            style={{ fontFamily: fonts.bodyMedium }}
          >
            {address
              ? `${address.block} · ${address.flat}, ${address.communityName}`
              : t('addDeliveryAddress', lang)}
          </Text>
          <ChevronRight size={13} color={colors.leaf} />
        </Pressy>
      </View>
      <MicrogreensHeaderButton />
      {showBoard ? (
        <Pressy
          onPress={() => router.push('/leaderboard')}
          haptics="select"
          accessibilityLabel={
            locked ? `${t('lbOpen', lang)}, ${t('lbComingSoon', lang)}` : t('lbOpen', lang)
          }
        >
          <Glass radius={radius.pill} innerStyle={styles.bell}>
            <Trophy size={20} color={colors.ink} strokeWidth={2.1} />
            {locked ? (
              <View style={styles.lock}>
                <Lock size={9} color={colors.white} strokeWidth={2.6} />
              </View>
            ) : null}
          </Glass>
        </Pressy>
      ) : null}
      <Pressy
        onPress={() => router.push('/notifications')}
        haptics="select"
        accessibilityLabel={
          count ? t('shopNotificationsUnread', lang, { count }) : t('shopNotifications', lang)
        }
      >
        <Glass radius={radius.pill} innerStyle={styles.bell}>
          <Bell size={20} color={colors.ink} strokeWidth={2.1} />
          {count > 0 && (
            <View style={styles.badge}>
              <Text variant="small" color={colors.white} style={styles.badgeText}>
                {count > 9 ? '9+' : count}
              </Text>
            </View>
          )}
        </Glass>
      </Pressy>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 20,
    paddingTop: 8,
    gap: 12,
  },
  addr: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 6,
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  bell: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: 7,
    right: 7,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: colors.tomato,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.white,
  },
  lock: {
    position: 'absolute',
    top: 7,
    right: 7,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: colors.ink2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: colors.white,
  },
  badgeText: { fontSize: 10, lineHeight: 13, fontFamily: fonts.bodyMedium },
});

/**
 * The greeting for right now, kept current: the home screen can stay open from morning into the
 * afternoon, and coming back to the app hours later must not show the old greeting.
 */
function useGreeting() {
  const [hello, setHello] = useState(() => greetingFor());
  useEffect(() => {
    const refresh = () => setHello(greetingFor());
    const timer = setInterval(refresh, 60_000);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && refresh());
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);
  return hello;
}
