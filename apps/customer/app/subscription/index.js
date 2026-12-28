import React, { useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, {
  FadeInDown,
  interpolate,
  interpolateColor,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, ChevronRight, Leaf, Sprout } from 'lucide-react-native';
import {
  Button,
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
import { DARK } from '../../src/features/microgreens/dark';
import { packTier, premiumPackId } from '../../src/features/microgreens/packTint';
import { MicrogreenArt } from '../../src/features/microgreens/MicrogreenArt';
import { PackBackdrop } from '../../src/features/microgreens/PackBackdrop';
import { MicrogreensLockup } from '../../src/features/microgreens/MicrogreensLogo';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { env } from '../../src/lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../../src/api/api';

/** Cheapest monthly price across a pack's sizes — what the card's "from ₹…/mo" shows. */
const fromPaise = (plan) =>
  Math.min(...(plan.sizes || []).map((s) => Number(s.pricePaise) || 0).filter((n) => n > 0));

const GAP = 14;

/**
 * One pack on the carousel: the pack photo under a dark scrim with a sprout price pill, then its
 * name, a line about it, and the weekly rhythm. Neighbours dim and shrink as they drift off-centre,
 * so the one in the middle reads as the chosen pack. The premium (all-greens) pack keeps its tag.
 * @param {{ plan: any, lang: string, tier: any, premium?: boolean, width: number, bannerH: number, index: number, scrollX: any, onPress: () => void }} props
 */
function PackCard({ plan, lang, tier, premium = false, width, bannerH, index, scrollX, onPress }) {
  const snap = width + GAP;
  const anim = useAnimatedStyle(() => {
    const d = scrollX.value - index * snap;
    const scale = interpolate(d, [-snap, 0, snap], [0.92, 1, 0.92], 'clamp');
    const opacity = interpolate(d, [-snap, 0, snap], [0.4, 1, 0.4], 'clamp');
    return { transform: [{ scale }], opacity };
  });
  return (
    <Animated.View style={[{ width, marginRight: GAP }, anim]}>
      <Pressy onPress={onPress} haptics="soft" scale={0.99}>
        <Glass
          tone="light"
          radius={radius.lg}
          innerStyle={[styles.card, { borderWidth: 1, borderColor: tier.edge }]}
          style={premium ? styles.cardGlow : styles.cardShadow}
        >
          <View style={[styles.banner, { height: bannerH }]}>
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
            <LinearGradient
              colors={['rgba(255,255,255,0.14)', 'rgba(255,255,255,0)']}
              style={styles.bannerSheen}
              pointerEvents="none"
            />
            <LinearGradient
              colors={['transparent', 'rgba(3,6,4,0.9)']}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
            {premium ? (
              <View style={[styles.tag, { backgroundColor: tier.accent }]}>
                <Sprout size={11} color={tier.ink} strokeWidth={2.6} />
                <Small style={[styles.tagTxt, { color: tier.ink }]}>
                  {t('subAllGreens', lang)}
                </Small>
              </View>
            ) : null}
            <View style={[styles.pricePill, { backgroundColor: tier.accent }]}>
              <Money paise={fromPaise(plan)} variant="smallMedium" color={tier.ink} />
              <Small style={{ color: tier.ink, opacity: 0.7 }}>{t('subPerMonth', lang)}</Small>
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
              <Leaf size={14} color={tier.accent} />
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
  const lang = useSelector(selectLanguage);
  const { width, height } = useWindowDimensions();
  const { data, isLoading, error, refetch } = useSubPlansQuery(undefined, {
    skip: !env.microgreens,
  });
  const mine = useMySubscriptionsQuery(undefined, { skip: !env.microgreens });
  const plans = data?.plans || [];
  const premiumId = premiumPackId(plans);
  const activeSub = (mine.data?.subscriptions || []).find(
    (s) => s.status === 'Active' || s.status === 'Paused',
  );

  // The card is most of the width with its neighbours peeking in; snapping centres each one.
  const CARD_W = Math.round(Math.min(width - 40, 360) * 0.86);
  const snap = CARD_W + GAP;
  // The card is tall — the photo grows to fill the space down to the footer, so each pack reads as a
  // big, swipeable panel rather than a small tile floating in empty wash. Sized off the room left
  // between the header and the footer (chrome estimated, then clamped), so it fills modern phones
  // and never overflows a short one; the carousel also flex-centres it to absorb any slack.
  const TOP_CHROME = activeSub ? 230 : 160; // header + hero + how-link + (manage row) + pick row
  const BELOW_CHROME = 150; // dots + "greens vary" line + the View-pack button
  const CARD_TEXT = 120; // the pack name / summary / "four boxes" block under the photo
  const regionH = height - insets.top - insets.bottom - TOP_CHROME - BELOW_CHROME;
  const bannerH = Math.round(Math.max(220, Math.min(regionH - CARD_TEXT, 430)));
  const sidePad = Math.max((width - CARD_W) / 2, 20);
  const scrollX = useSharedValue(0);
  const [active, setActive] = useState(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollX.value = e.contentOffset.x;
  });

  // The whole landing fades to the active pack's tier colour as the carousel scrolls — each pack
  // reads as its own world. Driven straight off the scroll offset so the wash tracks the swipe
  // (not just the settled page), blending from one pack's wash to the next.
  const bgTints = plans.length ? plans.map((p) => packTier(p, plans).wash) : [colors.canvas];
  const bgInput = plans.map((_, i) => i * snap);
  const bgStyle = useAnimatedStyle(() => {
    'worklet';
    if (bgTints.length < 2) return { backgroundColor: bgTints[0] || colors.canvas };
    return { backgroundColor: interpolateColor(scrollX.value, bgInput, bgTints) };
  }, [plans, snap]);

  const openPack = (p) =>
    router.push({ pathname: '/subscription/[planId]', params: { planId: p.id } });

  // Module is build-flagged off until payment ships (phase 2); keep the flow unreachable, so even a
  // stray deep link lands back on Home rather than an unfinished enroll screen.
  if (!env.microgreens) return <Redirect href="/(tabs)" />;

  const activePack = plans[active];
  const activeTier = packTier(activePack, plans);

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />
      <Animated.View style={[StyleSheet.absoluteFill, bgStyle]} pointerEvents="none" />
      {plans.map((p, i) => {
        const pt = packTier(p, plans);
        return (
          <PackBackdrop
            key={p.id}
            kind={pt.key}
            color={pt.motif}
            scrollX={scrollX}
            index={i}
            snap={snap}
          />
        );
      })}
      <LinearGradient
        colors={['rgba(255,255,255,0.6)', 'rgba(255,255,255,0.12)', 'rgba(255,255,255,0)']}
        locations={[0, 0.45, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
        <View style={styles.header}>
          <Pressy
            onPress={() => router.back()}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass tone="light" radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={DARK.text} />
            </Glass>
          </Pressy>
          <MicrogreensLockup
            size={30}
            color={colors.ink}
            sub={colors.ink3}
            stem={colors.leafDeep}
            leaf={colors.leaf}
          />
        </View>
        <Text variant="small" style={styles.heroTagline}>
          {t('subHero', lang)}
        </Text>
        <Pressy
          onPress={() => router.push('/subscription/how-it-works')}
          haptics="select"
          style={styles.howLink}
        >
          <Small variant="bodyMedium" style={{ color: colors.leafDeep }}>
            {t('subHowLink', lang)}
          </Small>
          <ChevronRight size={15} color={colors.leafDeep} />
        </Pressy>

        {activeSub ? (
          <Pressy onPress={() => router.push('/subscription/mine')} haptics="soft" scale={0.99}>
            <Glass tone="light" radius={radius.lg} innerStyle={styles.manageRow}>
              <Sprout size={16} color={colors.leafDeep} strokeWidth={2.4} />
              <View style={{ flex: 1 }}>
                <Text variant="small" color={DARK.text}>
                  {t('subMineTitle', lang)}
                </Text>
                <Small style={{ color: DARK.muted }}>
                  {activeSub.planName} ·{' '}
                  {t(activeSub.status === 'Paused' ? 'subStatusPaused' : 'subStatusActive', lang)}
                </Small>
              </View>
              <ChevronRight size={18} color={DARK.faint} />
            </Glass>
          </Pressy>
        ) : null}

        <View style={styles.pickRow}>
          <Small style={styles.sectionLabel}>{t('subChoosePack', lang).toUpperCase()}</Small>
          {plans.length > 1 ? (
            <Small style={{ color: DARK.faint }}>
              {active + 1} / {plans.length}
            </Small>
          ) : null}
        </View>
      </View>

      {isLoading ? (
        <View style={{ paddingHorizontal: sidePad, marginTop: 14 }}>
          <Skeleton height={300} radius={radius.lg} width={CARD_W} />
        </View>
      ) : error ? (
        <EmptyState
          title={t('subPacksEmpty', lang)}
          message={t('subPacksEmptySub', lang)}
          action={{ title: t('tryAgain', lang), onPress: refetch }}
          style={{ marginTop: 24, paddingHorizontal: 20 }}
        />
      ) : plans.length === 0 ? (
        <EmptyState
          title={t('subPacksEmpty', lang)}
          message={t('subPacksEmptySub', lang)}
          style={{ marginTop: 24, paddingHorizontal: 20 }}
        />
      ) : (
        <>
          <Animated.ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            snapToInterval={snap}
            decelerationRate="fast"
            disableIntervalMomentum
            onScroll={onScroll}
            scrollEventThrottle={16}
            onMomentumScrollEnd={(e) =>
              setActive(
                Math.max(
                  0,
                  Math.min(plans.length - 1, Math.round(e.nativeEvent.contentOffset.x / snap)),
                ),
              )
            }
            contentContainerStyle={{ paddingHorizontal: sidePad, paddingTop: 14, paddingBottom: 8 }}
            style={{ flexGrow: 0 }}
          >
            {plans.map((p, i) => (
              <PackCard
                key={p.id}
                plan={p}
                lang={lang}
                tier={packTier(p, plans)}
                premium={p.id === premiumId}
                width={CARD_W}
                bannerH={bannerH}
                index={i}
                scrollX={scrollX}
                onPress={() => openPack(p)}
              />
            ))}
          </Animated.ScrollView>

          <View style={styles.dots}>
            {plans.map((p, i) => (
              <View
                key={p.id}
                style={[
                  styles.dot,
                  i === active ? [styles.dotActive, { backgroundColor: activeTier.accent }] : null,
                ]}
              />
            ))}
          </View>

          <Animated.View
            entering={FadeInDown.duration(360).springify().damping(18)}
            style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}
          >
            <Small center style={{ color: DARK.faint, marginBottom: 12 }}>
              {t('subGreensVary', lang)}
            </Small>
            <Button
              title={t('subViewPack', lang)}
              variant="accent"
              size="md"
              accentColor={activeTier.accent}
              accentInk={activeTier.ink}
              disabled={!activePack}
              onPress={() => activePack && openPack(activePack)}
            />
          </Animated.View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  manageRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  pickRow: {
    marginTop: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionLabel: { letterSpacing: 1, marginLeft: 4, color: DARK.faint },
  heroTagline: { color: DARK.muted, marginTop: 10, marginBottom: 4, marginLeft: 2, lineHeight: 20 },
  howLink: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 6, marginLeft: 2 },

  card: { padding: 0, overflow: 'hidden' },
  cardShadow: { ...shadow.soft },
  cardGlow: { ...shadow.glow },
  banner: { height: 190, width: '100%', backgroundColor: DARK.bg2 },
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

  dots: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 7,
    marginTop: 10,
  },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: 'rgba(14,27,20,0.16)' },
  dotActive: { width: 22, backgroundColor: colors.sprout },

  footer: { marginTop: 'auto', paddingHorizontal: 20, paddingTop: 12 },
});
