import React from 'react';
import { Image, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import Svg, { Defs, RadialGradient, Rect, Stop } from 'react-native-svg';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, ChevronRight, Plus } from 'lucide-react-native';
import {
  EmptyState,
  Glass,
  Money,
  Pressy,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { radius, shadow, fonts, colors } from '../../src/theme';
import { planLight } from '../../src/features/microgreens/light';
import { premiumPackId } from '../../src/features/microgreens/packTint';
import { CupHero } from '../../src/features/microgreens/CupHero';
import { PackImageCarousel, packImages } from '../../src/features/microgreens/PackImageCarousel';
import { MicrogreensMark } from '../../src/features/microgreens/MicrogreensLogo';
import { MicroVibeWordmark } from '../../src/features/microgreens/MicroVibeWordmark';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { env } from '../../src/lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../../src/api/api';

/** A lush tray of real microgreens for the brand hero (clean image; the MicroVibe brand is live text
 * over it, so the line can be rebranded without re-shooting the photo). */
const HERO_IMG = require('../../assets/microgreens/card.jpg');

/** Cheapest monthly price across a pack's sizes — what the card's "₹…/mo" shows. */
const fromPaise = (plan) =>
  Math.min(...(plan.sizes || []).map((s) => Number(s.pricePaise) || 0).filter((n) => n > 0));

/** Soft ambient colour washes behind the page, echoing the artifact's blobs. */
function AmbientBlobs() {
  return (
    <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <RadialGradient id="b1" cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor="#CDF56A" stopOpacity="0.5" />
          <Stop offset="0.7" stopColor="#CDF56A" stopOpacity="0" />
        </RadialGradient>
        <RadialGradient id="b2" cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor="#BFE9D0" stopOpacity="0.55" />
          <Stop offset="0.7" stopColor="#BFE9D0" stopOpacity="0" />
        </RadialGradient>
        <RadialGradient id="b3" cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor="#F4E9B7" stopOpacity="0.5" />
          <Stop offset="0.7" stopColor="#F4E9B7" stopOpacity="0" />
        </RadialGradient>
      </Defs>
      <Rect x="58%" y="-70" width="240" height="240" rx="120" fill="url(#b1)" />
      <Rect x="-90" y="150" width="230" height="230" rx="115" fill="url(#b2)" />
      <Rect x="70%" y="60%" width="220" height="220" rx="110" fill="url(#b3)" />
    </Svg>
  );
}

/**
 * One pack tile in the 2-column grid: its hero (admin photo, else the pack's black cup tile) with a
 * veg mark (and, on the all-greens pack, an "all greens" tag), then name, the weekly rhythm, price
 * and a round accent "choose" button. The premium pack wears a dark card. Tapping opens the pack.
 * @param {{ plan: any, lang: string, premium?: boolean, cardW: number, tileW: number, onPress: () => void }} props
 */
function PackTile({ plan, lang, premium = false, cardW, tileW, onPress }) {
  const L = planLight(plan.id);
  const tileImages = packImages(plan);
  const cupW = tileW;
  const cupH = Math.round(cupW * (452 / 390));
  const greenCount = (plan.greens || []).length;
  const nameColor = premium ? '#FFFFFF' : L.ink;
  const subColor = premium ? 'rgba(243,245,239,0.7)' : L.ink2;
  const priceColor = premium ? L.accent : L.ink;

  return (
    <Pressy onPress={onPress} haptics="soft" scale={0.985} style={{ width: cardW }}>
      <View
        style={[
          styles.tile,
          shadow.soft,
          {
            backgroundColor: premium ? '#14241B' : L.surface,
            borderColor: premium ? '#14241B' : L.border,
          },
        ]}
      >
        <View style={[styles.tileHero, { backgroundColor: L.cup.bg }]}>
          {tileImages.length ? (
            <PackImageCarousel images={tileImages} name={plan.name} renderWidth={480} />
          ) : (
            <View style={styles.cupCrop} pointerEvents="none">
              <CupHero packId={plan.id} width={cupW} height={cupH} />
            </View>
          )}
          {premium ? (
            <View style={styles.allTag}>
              <Small style={styles.allTagTxt}>{t('subAllGreens', lang).toUpperCase()}</Small>
            </View>
          ) : (
            <View style={styles.vegMark}>
              <View style={styles.vegDot} />
            </View>
          )}
        </View>

        <View style={{ paddingHorizontal: 2, paddingTop: 10 }}>
          <Text variant="bodyMedium" numberOfLines={1} color={nameColor}>
            {plan.name}
          </Text>
          <Small style={{ marginTop: 1, color: subColor }} numberOfLines={1}>
            {t('subGreensWeekly', lang, { n: greenCount })}
          </Small>
        </View>

        <View style={styles.tileFoot}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 2 }}>
            <Money paise={fromPaise(plan)} variant="h3" color={priceColor} />
            <Small style={{ color: subColor }}>{t('subPerMonth', lang)}</Small>
          </View>
          <View style={[styles.chooseBtn, { backgroundColor: L.accent }]}>
            <Plus size={18} color={L.ctaInk} strokeWidth={2.6} />
          </View>
        </View>
      </View>
    </Pressy>
  );
}

export default function MicrogreensBrowse() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lang = useSelector(selectLanguage);
  const { width } = useWindowDimensions();
  const { data, isLoading, error, refetch } = useSubPlansQuery(undefined, {
    skip: !env.microgreens,
  });
  const mine = useMySubscriptionsQuery(undefined, { skip: !env.microgreens });
  const plans = React.useMemo(() => data?.plans || [], [data]);
  const premiumId = premiumPackId(plans);
  const activeSub = (mine.data?.subscriptions || []).find(
    (s) => s.status === 'Active' || s.status === 'Paused',
  );

  const openPack = (p) =>
    router.push({ pathname: '/subscription/[planId]', params: { planId: p.id } });

  // Module is build-flagged off until payment ships; keep the flow unreachable so a stray deep link
  // lands back on Home rather than an unfinished enroll screen.
  if (!env.microgreens) return <Redirect href="/(tabs)" />;

  const page = planLight();
  // The 2-column grid: inner tile width drives how big each cup hero draws.
  const cardW = Math.floor((width - 40 - 12) / 2);
  const tileW = cardW - 20;
  // Hero banner — shown whole at its own 1618:972 ratio across the content width (screen pad 20·2).
  const heroImgH = Math.round((width - 40) * (972 / 1618));

  return (
    <View style={[styles.root, { backgroundColor: page.bg }]}>
      <StatusBar style="dark" />
      <AmbientBlobs />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 28,
        }}
        showsVerticalScrollIndicator={false}
      >
        {/* Top bar — a real back button, the MicroVibe wordmark centred. */}
        <View style={styles.topBar}>
          <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={page.ink} />
            </Glass>
          </Pressy>
          <View style={styles.brandWrap}>
            <MicroVibeWordmark height={21} tone="brand" title="MicroVibe" />
          </View>
          <View style={styles.iconBtn} />
        </View>

        {/* Brand hero — a clean microgreens photo with the MicroVibe brand as live text over it. */}
        <Animated.View
          entering={FadeInDown.duration(360).springify().damping(18)}
          style={[styles.heroWrap, { height: heroImgH }]}
        >
          <Image source={HERO_IMG} style={StyleSheet.absoluteFill} resizeMode="cover" />
          <LinearGradient
            colors={['rgba(6,14,9,0.12)', 'rgba(6,14,9,0.28)', 'rgba(6,14,9,0.82)']}
            locations={[0, 0.45, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.heroBadge}>
            <MicrogreensMark size={13} tone="limeOnDark" />
            <Small style={styles.heroBadgeTxt}>{t('subThisWeeksBox', lang)}</Small>
          </View>
          <View style={styles.heroTextWrap}>
            <View style={styles.heroBrandWrap}>
              <MicroVibeWordmark height={34} tone="onDark" title="MicroVibe" />
            </View>
            <Text style={styles.heroHeadline} numberOfLines={1}>
              {t('subHeroHeadline', lang)}
            </Text>
          </View>
        </Animated.View>

        {activeSub ? (
          <Pressy
            onPress={() => router.push('/subscription/mine')}
            haptics="soft"
            scale={0.99}
            style={{ marginTop: 14 }}
          >
            <Glass radius={radius.lg} innerStyle={styles.manageRow}>
              <MicrogreensMark size={18} tone="inkOnLight" />
              <View style={{ flex: 1 }}>
                <Text variant="small" color={page.ink}>
                  {t('subMineTitle', lang)}
                </Text>
                <Small style={{ color: page.ink2 }}>
                  {activeSub.planName} ·{' '}
                  {t(activeSub.status === 'Paused' ? 'subStatusPaused' : 'subStatusActive', lang)}
                </Small>
              </View>
              <ChevronRight size={18} color={page.ink2} />
            </Glass>
          </Pressy>
        ) : null}

        {/* Section header */}
        <View style={styles.sectionHead}>
          <View style={{ flex: 1 }}>
            <Small style={[styles.sectionKicker, { color: page.ink2 }]}>
              {t('subFromTheFarm', lang).toUpperCase()}
            </Small>
            <Text variant="h3" color={page.ink} style={{ marginTop: 2 }}>
              {t('subChoosePack', lang)}
            </Text>
          </View>
        </View>

        {isLoading ? (
          <View style={styles.grid}>
            <Skeleton height={230} radius={radius.lg} style={{ flex: 1 }} />
            <Skeleton height={230} radius={radius.lg} style={{ flex: 1 }} />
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
          <>
            <View style={styles.grid}>
              {plans.map((p) => (
                <PackTile
                  key={p.id}
                  plan={p}
                  lang={lang}
                  premium={p.id === premiumId}
                  cardW={cardW}
                  tileW={tileW}
                  onPress={() => openPack(p)}
                />
              ))}
            </View>
            <Small style={{ color: page.ink2, marginTop: 16, lineHeight: 17 }}>
              {t('subGreensVary', lang)}
            </Small>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },

  topBar: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  brandWrap: { flex: 1, alignItems: 'center', marginHorizontal: 8 },
  heroWrap: { borderRadius: radius.xl, overflow: 'hidden', backgroundColor: '#CFE8D8' },
  heroBadge: {
    position: 'absolute',
    top: 12,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(8,18,12,0.5)',
    paddingHorizontal: 11,
    height: 30,
    borderRadius: radius.pill,
  },
  heroBadgeTxt: { fontFamily: fonts.bodySemi, color: colors.sprout, letterSpacing: 0.4 },
  heroTextWrap: { position: 'absolute', left: 16, right: 16, bottom: 14 },
  heroBrandWrap: { alignSelf: 'flex-start', marginBottom: 4 },
  heroHeadline: {
    fontFamily: fonts.bodyMedium,
    fontSize: 14,
    color: 'rgba(243,245,239,0.9)',
    marginTop: 2,
  },

  manageRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },

  sectionHead: { flexDirection: 'row', alignItems: 'flex-end', marginTop: 26, marginBottom: 14 },
  sectionKicker: { letterSpacing: 1.1, fontWeight: '600' },

  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  tile: {
    width: '100%',
    padding: 10,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth * 2,
  },
  tileHero: {
    aspectRatio: 1,
    borderRadius: radius.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cupCrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  vegMark: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 16,
    height: 16,
    borderRadius: 3,
    borderWidth: 2,
    borderColor: '#1E7A4C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  vegDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#1E7A4C' },
  allTag: {
    position: 'absolute',
    top: 8,
    left: 8,
    backgroundColor: 'rgba(205,245,106,0.18)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  allTagTxt: { fontSize: 9.5, fontWeight: '700', letterSpacing: 0.4, color: '#CDF56A' },
  tileFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    paddingTop: 10,
  },
  chooseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
