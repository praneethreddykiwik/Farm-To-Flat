import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import Animated, {
  Easing,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Check } from 'lucide-react-native';
import { Button, Glass, Mono, Screen, Small, Text } from '../../src/ui';
import { useGetOrderQuery } from '../../src/api/api';
import { colors, fonts, radius } from '../../src/theme';
import { formatDateShort, windowLabel } from '../../src/lib/dates';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { useSelector } from 'react-redux';

function Burst() {
  const s = useSharedValue(0);
  const ring = useSharedValue(0);
  useEffect(() => {
    s.value = withDelay(120, withSpring(1, { damping: 12, stiffness: 160 }));
    ring.value = withDelay(
      200,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 1400, easing: Easing.out(Easing.quad) }),
          withTiming(0, { duration: 0 }),
        ),
        3,
        false,
      ),
    );
  }, [s, ring]);
  const check = useAnimatedStyle(() => ({ transform: [{ scale: s.value }] }));
  const pulse = useAnimatedStyle(() => ({
    opacity: 1 - ring.value,
    transform: [{ scale: 1 + ring.value * 1.2 }],
  }));
  return (
    <View style={styles.burst}>
      <Animated.View style={[styles.ring, pulse]} />
      <Animated.View style={[styles.check, check]}>
        <Check size={44} color={colors.ink} strokeWidth={3} />
      </Animated.View>
    </View>
  );
}

export default function OrderSuccess() {
  // Light status text only while THIS screen is the one on show. It stays mounted underneath
  // the screens pushed over it, and a status-bar setting from a hidden screen still applies —
  // which left white clock digits on the pale screen that came next.
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const { data } = useGetOrderQuery(id);
  const order = data?.order;

  return (
    <Screen variant="night" edges={['top', 'bottom']}>
      {/* A night screen: the clock and battery need to be light to be seen on it. */}
      <StatusBar style={focused ? 'light' : 'dark'} />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Burst />
        <Animated.View
          entering={FadeInDown.delay(300).duration(500).springify().damping(18)}
          style={{ alignItems: 'center', marginTop: 28 }}
        >
          <Text style={styles.title}>{t('buyLockedIn', lang)}</Text>
          <Small color="rgba(243,245,239,0.7)" center style={{ marginTop: 8, maxWidth: 280 }}>
            {t('buySuccessBody', lang)}
          </Small>
        </Animated.View>
        {order ? (
          <Animated.View
            entering={FadeInDown.delay(480).duration(500).springify().damping(18)}
            style={{ width: '100%', marginTop: 28 }}
          >
            <Glass tone="dark" radius={radius.xl} innerStyle={styles.card}>
              <View style={styles.row}>
                <Small color="rgba(243,245,239,0.6)" style={{ flexShrink: 0 }}>
                  {t('buyOrderLabel', lang)}
                </Small>
                <Mono
                  color={colors.sprout}
                  style={{ flex: 1, textAlign: 'right', marginLeft: 12 }}
                  numberOfLines={1}
                >
                  {order.orderNumber}
                </Mono>
              </View>
              <View style={styles.row}>
                <Small color="rgba(243,245,239,0.6)" style={{ flexShrink: 0 }}>
                  {t('buyArrivesLabel', lang)}
                </Small>
                <Text
                  variant="bodyMedium"
                  color={colors.inkOnDark}
                  style={{ flex: 1, textAlign: 'right', marginLeft: 12 }}
                  numberOfLines={1}
                >
                  {formatDateShort(order.deliveryDate)} · {windowLabel(order.window, null, lang)}
                </Text>
              </View>
              <View style={styles.row}>
                <Small color="rgba(243,245,239,0.6)" style={{ flexShrink: 0 }}>
                  {t('buyToLabel', lang)}
                </Small>
                <Text
                  variant="bodyMedium"
                  color={colors.inkOnDark}
                  style={{ flex: 1, textAlign: 'right', marginLeft: 12 }}
                  numberOfLines={1}
                >
                  {order.address.block} · {order.address.flat}
                </Text>
              </View>
            </Glass>
          </Animated.View>
        ) : null}
      </View>
      <Animated.View entering={FadeInDown.delay(640).duration(500)} style={{ paddingBottom: 8 }}>
        <Button
          title={t('buyTrackOrder', lang)}
          variant="accent"
          onPress={() => router.replace({ pathname: '/order/[id]', params: { id } })}
        />
        <Button
          title={t('buyBackToCatalog', lang)}
          variant="glass"
          onPress={() => router.replace('/(tabs)')}
          style={{ marginTop: 6 }}
        />
      </Animated.View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  burst: { width: 140, height: 140, alignItems: 'center', justifyContent: 'center' },
  ring: {
    position: 'absolute',
    width: 120,
    height: 120,
    borderRadius: 60,
    borderWidth: 2,
    borderColor: colors.sprout,
  },
  check: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.sprout,
    shadowOpacity: 0.5,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 0 },
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 40,
    lineHeight: 50,
    letterSpacing: -0.8,
    color: colors.inkOnDark,
  },
  card: { padding: 18, gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
