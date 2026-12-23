import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, ChevronRight, Plus, Sprout } from 'lucide-react-native';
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
import { colors, fonts, radius } from '../../src/theme';
import { packTint, premiumPackId, MG_DARK } from '../../src/features/microgreens/packTint';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { env } from '../../src/lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../../src/api/api';

/** Cheapest monthly price across a pack's sizes — what the tile's "from ₹…/mo" shows. */
const fromPaise = (plan) =>
  Math.min(...(plan.sizes || []).map((s) => Number(s.pricePaise) || 0).filter((n) => n > 0));

const greensCount = (plan) =>
  Array.isArray(plan.greens) ? plan.greens.length : Number(plan.greenCount) || 0;

/**
 * A pack tile — the microgreens grid's signature: a gradient tile with a sprout mark (or the pack
 * photo when there is one), the name, how many greens, the Fraunces price and a lime "choose" dot.
 * The rotating / all-greens pack wears the dark night card instead.
 * @param {{ plan: any, lang: string, delay?: number, dark?: boolean, onPress: () => void }} props
 */
function PackTile({ plan, lang, delay = 0, dark = false, onPress }) {
  const tint = dark ? MG_DARK : packTint(plan);
  const n = greensCount(plan);
  return (
    <Animated.View
      entering={FadeInDown.delay(delay).duration(360).springify().damping(18)}
      style={styles.tileWrap}
    >
      <Pressy onPress={onPress} haptics="soft" scale={0.985} style={{ flex: 1 }}>
        <View style={[styles.tile, dark ? styles.tileDark : styles.tileLight]}>
          <View style={styles.tilePic}>
            {plan.image ? (
              <ProductImage
                uri={plan.image}
                name={plan.name}
                tint="mint"
                size="fill"
                radius={0}
                renderWidth={360}
              />
            ) : (
              <LinearGradient colors={tint.grad} style={StyleSheet.absoluteFill} />
            )}
            {!plan.image ? (
              <Sprout size={40} color={tint.leaf} strokeWidth={2.2} style={styles.tileLeaf} />
            ) : null}
            {dark ? (
              <View style={styles.allGreens}>
                <Small style={styles.allGreensTxt}>{t('subAllGreens', lang)}</Small>
              </View>
            ) : null}
          </View>

          <View style={{ paddingHorizontal: 4, paddingTop: 10 }}>
            <Text
              variant="bodyMedium"
              numberOfLines={1}
              style={dark ? { color: colors.white } : null}
            >
              {plan.name}
            </Text>
            <Small
              numberOfLines={1}
              style={{ marginTop: 1, color: dark ? '#9FB595' : colors.ink3 }}
            >
              {n > 0 ? t('subGreensWeekly', lang, { n }) : plan.summary || t('subRhythm', lang)}
            </Small>
          </View>

          <View style={styles.tileFoot}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline' }}>
              <Money
                paise={fromPaise(plan)}
                variant="h3"
                color={dark ? colors.sprout : colors.ink}
              />
              <Small style={{ color: dark ? '#9FB595' : colors.ink3 }}>
                {t('subPerMonth', lang)}
              </Small>
            </View>
            <View style={styles.choose}>
              <Plus size={18} color={colors.ink} strokeWidth={2.6} />
            </View>
          </View>
        </View>
      </Pressy>
    </Animated.View>
  );
}

export default function MicrogreensBrowse() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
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
      <Ambient />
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
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          <Display>{t('subTitle', lang)}</Display>
        </View>

        {/* Harvest hero banner */}
        <Animated.View entering={FadeInDown.duration(360).springify().damping(18)}>
          <LinearGradient
            colors={[colors.leafSoft, colors.mint]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.hero}
          >
            <Small style={styles.heroEyebrow}>{t('subThisWeeksBox', lang).toUpperCase()}</Small>
            <Text style={styles.heroTitle}>{t('subHeroHeadline', lang)}</Text>
            <Small style={styles.heroBody}>{t('subHero', lang)}</Small>
            <View style={styles.heroChip}>
              <Sprout size={14} color={colors.sprout} strokeWidth={2.4} />
              <Small style={styles.heroChipTxt}>{t('subGrownToOrder', lang)}</Small>
            </View>
          </LinearGradient>
        </Animated.View>

        {activeSub ? (
          <Animated.View
            entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
            style={{ marginTop: 12 }}
          >
            <Pressy onPress={() => router.push('/subscription/mine')} haptics="soft" scale={0.99}>
              <Glass radius={radius.lg} innerStyle={styles.manageRow}>
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium">{t('subMineTitle', lang)}</Text>
                  <Small muted style={{ marginTop: 2 }}>
                    {activeSub.planName} ·{' '}
                    {t(activeSub.status === 'Paused' ? 'subStatusPaused' : 'subStatusActive', lang)}
                  </Small>
                </View>
                <ChevronRight size={20} color={colors.ink} style={{ opacity: 0.4 }} />
              </Glass>
            </Pressy>
          </Animated.View>
        ) : null}

        {/* Section header */}
        <View style={styles.sectionHead}>
          <Small style={styles.sectionEyebrow}>{t('subFromTheFarm', lang).toUpperCase()}</Small>
          <Text variant="bodyMedium" style={{ marginTop: 2 }}>
            {t('subChoosePack', lang)}
          </Text>
        </View>

        {isLoading ? (
          <View style={styles.grid}>
            <Skeleton height={210} radius={radius.lg} style={styles.tileWrap} />
            <Skeleton height={210} radius={radius.lg} style={styles.tileWrap} />
            <Skeleton height={210} radius={radius.lg} style={styles.tileWrap} />
            <Skeleton height={210} radius={radius.lg} style={styles.tileWrap} />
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
          <View style={styles.grid}>
            {plans.map((p, i) => (
              <PackTile
                key={p.id}
                plan={p}
                lang={lang}
                delay={80 + i * 40}
                dark={p.id === premiumId}
                onPress={() =>
                  router.push({ pathname: '/subscription/[planId]', params: { planId: p.id } })
                }
              />
            ))}
          </View>
        )}

        {plans.length > 0 ? (
          <Small muted style={{ marginTop: 14, lineHeight: 18 }}>
            {t('subGreensVary', lang)}
          </Small>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  // hero
  hero: { borderRadius: radius.lg, padding: 18, overflow: 'hidden' },
  heroEyebrow: { fontWeight: '600', letterSpacing: 1.1, color: colors.leafDeep, fontSize: 11 },
  heroTitle: {
    fontFamily: fonts.displayBold,
    fontSize: 23,
    lineHeight: 27,
    letterSpacing: -0.4,
    color: colors.ink,
    marginTop: 5,
  },
  heroBody: { color: colors.leafDeep, marginTop: 7, lineHeight: 18, maxWidth: '88%' },
  heroChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 13,
    backgroundColor: colors.night,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  heroChipTxt: { color: colors.inkOnDark, fontWeight: '500' },

  manageRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 },

  // section + grid
  sectionHead: { marginTop: 24, marginBottom: 2 },
  sectionEyebrow: { fontWeight: '500', letterSpacing: 1.1, color: colors.ink3, fontSize: 11 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  tileWrap: { width: '48%', marginBottom: 12 },

  // tile
  tile: { flex: 1, borderRadius: radius.lg, padding: 10 },
  tileLight: {
    backgroundColor: colors.glassStrong,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.glassBorder,
  },
  tileDark: {
    backgroundColor: colors.night2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.night2,
  },
  tilePic: {
    aspectRatio: 1,
    borderRadius: radius.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileLeaf: { opacity: 0.92 },
  allGreens: {
    position: 'absolute',
    top: 8,
    left: 8,
    backgroundColor: 'rgba(205,245,106,0.18)',
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  allGreensTxt: { fontSize: 9.5, fontWeight: '600', letterSpacing: 0.4, color: colors.sprout },
  tileFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingTop: 10,
  },
  choose: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
