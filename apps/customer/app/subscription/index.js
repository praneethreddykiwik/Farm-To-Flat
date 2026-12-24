import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, ChevronRight, Leaf, Sprout } from 'lucide-react-native';
import {
  Ambient,
  Display,
  EmptyState,
  Glass,
  Money,
  Pressy,
  ProductImage,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { colors, radius, shadow } from '../../src/theme';
import { DARK, NEON } from '../../src/features/microgreens/dark';
import { NeonGlow } from '../../src/features/microgreens/NeonGlow';
import { premiumPackId } from '../../src/features/microgreens/packTint';
import { MicrogreenArt } from '../../src/features/microgreens/MicrogreenArt';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { env } from '../../src/lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../../src/api/api';

/** Cheapest monthly price across a pack's sizes — what the card's "from ₹…/mo" shows. */
const fromPaise = (plan) =>
  Math.min(...(plan.sizes || []).map((s) => Number(s.pricePaise) || 0).filter((n) => n > 0));

/**
 * A pack card on the night canvas: the pack photo under a dark scrim with a sprout price pill, then
 * its name, a line about it, and the weekly rhythm. The premium (all-greens) pack gets a sprout tag.
 * @param {{ plan: any, lang: string, premium?: boolean, delay?: number, onPress: () => void }} props
 */
function PackCard({ plan, lang, premium = false, delay = 0, onPress }) {
  return (
    <Animated.View
      entering={FadeInDown.delay(delay).duration(360).springify().damping(18)}
      style={{ marginTop: 12 }}
    >
      <Pressy onPress={onPress} haptics="soft" scale={0.99}>
        <Glass
          tone="dark"
          radius={radius.lg}
          innerStyle={styles.card}
          style={premium ? styles.cardGlow : styles.cardShadow}
        >
          <View style={styles.banner}>
            {plan.image ? (
              <ProductImage
                uri={plan.image}
                name={plan.name}
                tint="mint"
                size="fill"
                radius={0}
                renderWidth={960}
              />
            ) : (
              <MicrogreenArt kind="pack" item={plan} size="fill" radius={0} />
            )}
            {/* a faint light rake across the top, then the deep scrim the price sits on */}
            <LinearGradient
              colors={['rgba(255,255,255,0.14)', 'rgba(255,255,255,0)']}
              style={styles.bannerSheen}
              pointerEvents="none"
            />
            <LinearGradient
              colors={['transparent', 'rgba(5,11,8,0.86)']}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
            {premium ? (
              <View style={styles.tag}>
                <Sprout size={11} color={colors.night} strokeWidth={2.6} />
                <Small style={styles.tagTxt}>{t('subAllGreens', lang)}</Small>
              </View>
            ) : null}
            <View style={styles.pricePill}>
              <Money paise={fromPaise(plan)} variant="smallMedium" color={colors.night} />
              <Small style={{ color: 'rgba(11,21,16,0.7)' }}>{t('subPerMonth', lang)}</Small>
            </View>
          </View>
          <View style={{ padding: 16 }}>
            <View style={styles.cardRow}>
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" numberOfLines={1} color={DARK.text}>
                  {plan.name}
                </Text>
                {plan.summary ? (
                  <Small
                    numberOfLines={2}
                    style={{ marginTop: 3, lineHeight: 18, color: DARK.muted }}
                  >
                    {plan.summary}
                  </Small>
                ) : null}
              </View>
              <ChevronRight size={20} color={DARK.faint} />
            </View>
            <View style={styles.cardFoot}>
              <Leaf size={14} color={colors.sprout} />
              <Small style={{ color: DARK.muted }}>{t('subFourBoxes', lang)}</Small>
            </View>
          </View>
        </Glass>
      </Pressy>
    </Animated.View>
  );
}

export default function MicrogreensBrowse() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);
  const { data, isLoading, error, refetch } = useSubPlansQuery(undefined, {
    skip: !env.microgreens,
  });
  const mine = useMySubscriptionsQuery(undefined, { skip: !env.microgreens });
  const plans = data?.plans || [];
  const premiumId = premiumPackId(plans);
  const activeSub = (mine.data?.subscriptions || []).find(
    (s) => s.status === 'Active' || s.status === 'Paused',
  );

  // Module is build-flagged off until payment ships (phase 2); keep the flow unreachable, so even a
  // stray deep link lands back on Home rather than an unfinished enroll screen.
  if (!env.microgreens) return <Redirect href="/(tabs)" />;

  return (
    <View style={styles.root}>
      <StatusBar style={focused ? 'light' : 'dark'} />
      <Ambient variant="night" />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 40,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Pressy
            onPress={() => router.back()}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={DARK.text} />
            </Glass>
          </Pressy>
          <Display color={DARK.text}>{t('subTitle', lang)}</Display>
        </View>

        {/* Intro — the grow-light glow breathes behind a lit glass card */}
        <Animated.View
          entering={FadeInDown.duration(360).springify().damping(18)}
          style={styles.heroWrap}
        >
          <NeonGlow width={360} height={240} style={styles.heroGlow} />
          <Glass tone="dark" radius={radius.xl} innerStyle={styles.hero} style={styles.heroCard}>
            <LinearGradient
              colors={NEON.sheen}
              start={{ x: 0, y: 0 }}
              end={{ x: 0.6, y: 1 }}
              style={styles.sheen}
              pointerEvents="none"
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={styles.heroIcon}>
                <Sprout size={22} color={colors.night} strokeWidth={2.4} />
              </View>
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" color={DARK.text}>
                  {t('subHero', lang)}
                </Text>
                <Small style={{ marginTop: 4, color: DARK.muted }}>{t('subRhythm', lang)}</Small>
              </View>
            </View>
            <View style={styles.grownChip}>
              <Sprout size={14} color={colors.sprout} strokeWidth={2.4} />
              <Small style={styles.grownChipTxt}>{t('subGrownToOrder', lang)}</Small>
            </View>
          </Glass>
        </Animated.View>

        {activeSub ? (
          <Animated.View
            entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
            style={{ marginTop: 12 }}
          >
            <Pressy onPress={() => router.push('/subscription/mine')} haptics="soft" scale={0.99}>
              <Glass tone="dark" radius={radius.lg} innerStyle={styles.manageRow}>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" color={DARK.text}>
                    {t('subMineTitle', lang)}
                  </Text>
                  <Small style={{ marginTop: 2, color: DARK.muted }}>
                    {activeSub.planName} ·{' '}
                    {t(activeSub.status === 'Paused' ? 'subStatusPaused' : 'subStatusActive', lang)}
                  </Small>
                </View>
                <ChevronRight size={20} color={DARK.faint} />
              </Glass>
            </Pressy>
          </Animated.View>
        ) : null}

        <View style={{ height: 20 }} />
        <Small style={styles.sectionLabel}>{t('subChoosePack', lang).toUpperCase()}</Small>

        {isLoading ? (
          <View style={{ gap: 12, marginTop: 12 }}>
            <Skeleton height={230} radius={radius.lg} />
            <Skeleton height={230} radius={radius.lg} />
          </View>
        ) : error ? (
          <EmptyState
            title={t('subPacksEmpty', lang)}
            message={t('subPacksEmptySub', lang)}
            action={{ title: t('tryAgain', lang), onPress: refetch }}
            style={{ marginTop: 24 }}
          />
        ) : plans.length === 0 ? (
          <EmptyState
            title={t('subPacksEmpty', lang)}
            message={t('subPacksEmptySub', lang)}
            style={{ marginTop: 24 }}
          />
        ) : (
          plans.map((p, i) => (
            <PackCard
              key={p.id}
              plan={p}
              lang={lang}
              premium={p.id === premiumId}
              delay={80 + i * 40}
              onPress={() =>
                router.push({ pathname: '/subscription/[planId]', params: { planId: p.id } })
              }
            />
          ))
        )}

        {plans.length > 0 ? (
          <Small center style={{ marginTop: 18, color: DARK.faint }}>
            {t('subGreensVary', lang)}
          </Small>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.night },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  heroWrap: { position: 'relative' },
  heroGlow: { position: 'absolute', top: -56, alignSelf: 'center' },
  heroCard: { ...shadow.glow },
  hero: { padding: 16, overflow: 'hidden' },
  sheen: { position: 'absolute', top: 0, left: 0, right: 0, height: '70%' },
  heroIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.glow,
  },
  grownChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 14,
    backgroundColor: DARK.chip,
    borderWidth: 1,
    borderColor: NEON.edge,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  grownChipTxt: { color: colors.sprout, fontWeight: '600' },

  manageRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 },

  card: { padding: 0, overflow: 'hidden' },
  cardShadow: { ...shadow.soft },
  cardGlow: { ...shadow.glow },
  banner: { height: 160, width: '100%', backgroundColor: colors.night2 },
  bannerSheen: { position: 'absolute', top: 0, left: 0, right: 0, height: '55%' },
  tag: {
    position: 'absolute',
    top: 12,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.sprout,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
    ...shadow.glow,
  },
  tagTxt: { fontSize: 10, fontWeight: '800', letterSpacing: 0.5, color: colors.night },
  pricePill: {
    position: 'absolute',
    left: 14,
    bottom: 12,
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: colors.sprout,
    ...shadow.glow,
  },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DARK.hair,
  },
  sectionLabel: { letterSpacing: 1, marginLeft: 4, color: DARK.faint },
});
