import React from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { useRouter } from 'expo-router';
import { useSelector } from 'react-redux';
import { ChevronRight } from 'lucide-react-native';
import { Ambient, Display, Pressy, Small, Text } from '../../src/ui';
import { MicrogreensMark } from '../../src/features/microgreens/MicrogreensLogo';
import { useSubPlansQuery } from '../../src/api/api';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { env } from '../../src/lib/env';
import { t } from '../../src/lib/i18n';
import { colors, fonts, radius } from '../../src/theme';

/** A clean, text-free tray of real microgreens for the Categories card (bundled, so it ships OTA). */
const CARD_IMG = require('../../assets/microgreens/card.jpg');

/**
 * Categories — the browse tab (in the slot where Wallet used to sit). For now it holds a single
 * Fooducia line: the weekly microgreens box, shown as a full-bleed image card that opens the
 * subscription flow. More product lines can join it here as they launch.
 */
export default function Categories() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const lang = useSelector(selectLanguage);
  const { data } = useSubPlansQuery(undefined, { skip: !env.microgreens });
  const hasPacks = env.microgreens && (data?.plans || []).length > 0;

  return (
    <View style={styles.root}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingHorizontal: 20, paddingBottom: 160 }}
        showsVerticalScrollIndicator={false}
      >
        <Display>{t('shopTabCategories', lang)}</Display>
        <Small muted style={{ marginTop: 4 }}>
          {t('shopCategoriesSub', lang)}
        </Small>

        {hasPacks ? (
          <Animated.View
            entering={FadeInDown.duration(380).springify().damping(18)}
            style={{ marginTop: 18 }}
          >
            <Pressy
              onPress={() => router.push('/subscription')}
              haptics="soft"
              scale={0.99}
              accessibilityRole="button"
              accessibilityLabel={t('subTitle', lang)}
            >
              <View style={styles.card}>
                <Image source={CARD_IMG} style={StyleSheet.absoluteFill} resizeMode="cover" />
                <LinearGradient
                  colors={['rgba(8,18,12,0)', 'rgba(8,18,12,0.2)', 'rgba(8,18,12,0.82)']}
                  locations={[0, 0.45, 1]}
                  style={StyleSheet.absoluteFill}
                />
                <View style={styles.badge}>
                  <MicrogreensMark size={14} tone="limeOnDark" />
                  <Text variant="small" color={colors.sprout} style={styles.badgeTxt}>
                    {t('subThisWeeksBox', lang)}
                  </Text>
                </View>
                <View style={styles.cardBody}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.cardTitle}>{t('subTitle', lang)}</Text>
                    <Text
                      variant="small"
                      color="rgba(243,245,239,0.82)"
                      numberOfLines={1}
                      style={{ marginTop: 4 }}
                    >
                      {t('subRhythm', lang)}
                    </Text>
                  </View>
                  <View style={styles.cta}>
                    <ChevronRight size={20} color={colors.ink} strokeWidth={2.4} />
                  </View>
                </View>
              </View>
            </Pressy>
          </Animated.View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  card: {
    height: 232,
    borderRadius: radius.xl,
    overflow: 'hidden',
    backgroundColor: '#CFE8D8',
  },
  badge: {
    position: 'absolute',
    top: 14,
    left: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(8,18,12,0.5)',
    paddingHorizontal: 12,
    height: 32,
    borderRadius: radius.pill,
  },
  badgeTxt: { fontFamily: fonts.bodySemi, letterSpacing: 0.4 },
  cardBody: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: 18,
    gap: 12,
  },
  cardTitle: {
    fontFamily: fonts.display,
    fontSize: 26,
    lineHeight: 30,
    letterSpacing: -0.4,
    color: '#FFFFFF',
  },
  cta: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
