import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Redirect, useRouter } from 'expo-router';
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
import { colors, radius } from '../../src/theme';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { env } from '../../src/lib/env';
import { useSubPlansQuery, useMySubscriptionsQuery } from '../../src/api/api';

/** Cheapest monthly price across a pack's sizes — what the card's "from ₹…/mo" shows. */
const fromPaise = (plan) =>
  Math.min(...(plan.sizes || []).map((s) => Number(s.pricePaise) || 0).filter((n) => n > 0));

/** @param {{ plan: any, lang: string, delay?: number, onPress: () => void }} props */
function PackCard({ plan, lang, delay = 0, onPress }) {
  return (
    <Animated.View
      entering={FadeInDown.delay(delay).duration(360).springify().damping(18)}
      style={{ marginTop: 14 }}
    >
      <Pressy onPress={onPress} haptics="soft" scale={0.99}>
        <Glass radius={radius.lg} innerStyle={styles.card}>
          <View style={styles.banner}>
            <ProductImage
              uri={plan.image}
              name={plan.name}
              tint="mint"
              size="fill"
              radius={0}
              renderWidth={960}
            />
            <LinearGradient
              colors={['transparent', 'rgba(8,18,12,0.55)']}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            />
            <View style={styles.pricePill}>
              <Money paise={fromPaise(plan)} variant="smallMedium" color={colors.white} />
              <Small style={{ color: 'rgba(255,255,255,0.78)' }}>{t('subPerMonth', lang)}</Small>
            </View>
          </View>
          <View style={{ padding: 16 }}>
            <View style={styles.cardRow}>
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium" numberOfLines={1}>
                  {plan.name}
                </Text>
                {plan.summary ? (
                  <Small muted numberOfLines={2} style={{ marginTop: 3, lineHeight: 18 }}>
                    {plan.summary}
                  </Small>
                ) : null}
              </View>
              <ChevronRight size={20} color={colors.ink} style={{ opacity: 0.4 }} />
            </View>
            <View style={styles.cardFoot}>
              <Leaf size={14} color={colors.leafDeep} />
              <Small muted>{t('subFourBoxes', lang)}</Small>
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
  const { data, isLoading, error, refetch } = useSubPlansQuery(undefined, {
    skip: !env.microgreens,
  });
  // If the household already has a live plan, offer a shortcut to manage it.
  const mine = useMySubscriptionsQuery(undefined, { skip: !env.microgreens });
  const plans = data?.plans || [];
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
          <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          <Display>{t('subTitle', lang)}</Display>
        </View>

        <Animated.View entering={FadeInDown.duration(360).springify().damping(18)}>
          <Glass radius={radius.xl} innerStyle={styles.hero}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Sprout size={26} color={colors.leafDeep} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium">{t('subHero', lang)}</Text>
                <Small muted style={{ marginTop: 4 }}>
                  {t('subRhythm', lang)}
                </Small>
              </View>
            </View>
          </Glass>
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

        <View style={{ height: 18 }} />
        <Small muted style={styles.sectionLabel}>
          {t('subChoosePack', lang).toUpperCase()}
        </Small>

        {isLoading ? (
          <View style={{ gap: 12, marginTop: 12 }}>
            <Skeleton height={120} radius={radius.lg} />
            <Skeleton height={120} radius={radius.lg} />
            <Skeleton height={120} radius={radius.lg} />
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
              delay={80 + i * 40}
              onPress={() =>
                router.push({ pathname: '/subscription/[planId]', params: { planId: p.id } })
              }
            />
          ))
        )}

        {plans.length > 0 ? (
          <Small muted center style={{ marginTop: 18 }}>
            {t('subGreensVary', lang)}
          </Small>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  hero: { padding: 18, backgroundColor: 'rgba(166,227,192,0.18)' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  card: { padding: 0, overflow: 'hidden' },
  banner: { height: 150, width: '100%', backgroundColor: 'rgba(166,227,192,0.25)' },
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
    backgroundColor: 'rgba(8,18,12,0.5)',
  },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  manageRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 },
  sectionLabel: { letterSpacing: 1, marginLeft: 4 },
});
