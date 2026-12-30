import React from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowRight, Sprout } from 'lucide-react-native';
import { Glass, Pressy, Small, Text } from '../ui';
import { colors, fonts, radius } from '../theme';
import { useSelector } from 'react-redux';
import { selectLanguage } from '../features/ui/uiSlice';
import { MicrogreensMark } from '../features/microgreens/MicrogreensLogo';
import { relativeDayLabel, windowLabel } from '../lib/dates';
import { t } from '../lib/i18n';
import { env } from '../lib/env';
import { useSubPlansQuery } from '../api/api';

/**
 * The "harvest" card: what is being picked tonight and when it lands. Dark glass over a green field.
 * @param {{ nextWindow?: { date: string, window: string }|null, onPress: () => void }} props
 */
export function HarvestBanner({ nextWindow, onPress }) {
  const lang = useSelector(selectLanguage);
  const router = useRouter();
  // The weekly-microgreens door, shown beside "Build a basket" only when the module is live here
  // (same gate as the standalone MicrogreensBanner, so the hero never offers a dead link).
  const { data: subData } = useSubPlansQuery(undefined, { skip: !env.microgreens });
  const hasMicro = env.microgreens && (subData?.plans || []).length > 0;
  // Lower-cased because it reads as part of a sentence ("delivered tomorrow morning"), and taken
  // from the window itself so a community that runs an afternoon slot doesn't get called an evening
  // one. Today reads "this morning" (never "today morning"); "Tomorrow" drops its capital
  // mid-sentence; a weekday ("Sat 15") keeps its own.
  const day = nextWindow ? relativeDayLabel(nextWindow.date) : '';
  const slot = nextWindow ? windowLabel(nextWindow.window, nextWindow, lang).toLowerCase() : '';
  const when = !nextWindow
    ? t('shopHarvestWhenWeek', lang)
    : day === 'Today'
      ? t('shopHarvestWhenToday', lang, { window: slot })
      : day === 'Tomorrow'
        ? t('shopHarvestWhenTomorrow', lang, { window: slot })
        : t('shopHarvestWhenDay', lang, { day, window: slot });
  return (
    <Animated.View entering={FadeInDown.duration(420).springify().damping(18)} style={styles.wrap}>
      <Pressy onPress={onPress} haptics="soft" scale={0.985}>
        <View style={styles.card}>
          <LinearGradient
            colors={['#0F2A1C', '#1E7A4C', '#3FA46F']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View style={styles.ring} />
          <View style={styles.ring2} />
          <View style={styles.content}>
            <View style={styles.row}>
              <Glass tone="dark" radius={radius.pill} elevated={false} innerStyle={styles.pill}>
                <Sprout size={14} color={colors.sprout} />
                <Small color={colors.sprout} style={{ fontFamily: fonts.bodyMedium }}>
                  {t('shopPickedTonight', lang)}
                </Small>
              </Glass>
            </View>
            <Text style={styles.title}>{t('shopHarvestTitle', lang, { when })}</Text>
            <Small color="rgba(243,245,239,0.78)" style={{ marginTop: 6, maxWidth: 240 }}>
              {/* Says what we do. "Never from a cold room" said what others do, by implication.
                  "Picked" and "cut" are off the copy list (Rapture7 positioning, WP-5). */}
              {t('shopNothingPickedUntil', lang)}
            </Small>
            <View style={[styles.row, { marginTop: 14, gap: 10 }]}>
              <View style={styles.cta}>
                <Text variant="smallMedium" color={colors.ink}>
                  {t('shopBuildBasket', lang)}
                </Text>
                <ArrowRight size={16} color={colors.ink} />
              </View>
              {hasMicro ? (
                <Pressy
                  onPress={() => router.push('/subscription')}
                  haptics="soft"
                  scale={0.95}
                  accessibilityLabel={t('subTitle', lang)}
                >
                  <View style={styles.microCta}>
                    <MicrogreensMark size={14} tone="limeOnDark" />
                    <Text variant="smallMedium" color={colors.sprout}>
                      {t('subMicrogreens', lang)}
                    </Text>
                  </View>
                </Pressy>
              ) : null}
            </View>
          </View>
        </View>
      </Pressy>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // The home list already pads 14 pt; this lands the card 20 pt from the screen edge.
  wrap: { paddingHorizontal: 6 },
  card: { borderRadius: radius.xl, overflow: 'hidden', minHeight: 176 },
  ring: {
    position: 'absolute',
    right: -60,
    top: -70,
    width: 220,
    height: 220,
    borderRadius: 110,
    borderWidth: 40,
    borderColor: 'rgba(205,245,106,0.16)',
  },
  ring2: {
    position: 'absolute',
    right: 40,
    bottom: -90,
    width: 160,
    height: 160,
    borderRadius: 80,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  content: { padding: 20 },
  row: { flexDirection: 'row', alignItems: 'center' },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 24,
    lineHeight: 28,
    letterSpacing: -0.4,
    color: colors.inkOnDark,
    marginTop: 12,
    maxWidth: 260,
  },
  cta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.sprout,
    paddingHorizontal: 14,
    height: 36,
    borderRadius: radius.pill,
  },
  // The microgreens door: a calm dark-glass pill ringed in the brand lime, echoing the home
  // sprout button — distinct from the solid-lime "Build a basket" primary, and at home on the card.
  microCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(8,18,12,0.5)',
    borderWidth: 1.5,
    borderColor: 'rgba(205,245,106,0.9)',
    paddingHorizontal: 14,
    height: 36,
    borderRadius: radius.pill,
  },
});
