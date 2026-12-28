import React, { useEffect, useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, HeartPulse, Sprout, UtensilsCrossed } from 'lucide-react-native';
import {
  Ambient,
  Display,
  Glass,
  Label,
  Pressy,
  ProductImage,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { colors, radius, shadow } from '../../src/theme';
import { DARK, NEON } from '../../src/features/microgreens/dark';
import { MicrogreenArt } from '../../src/features/microgreens/MicrogreenArt';
import { NeonGlow } from '../../src/features/microgreens/NeonGlow';
import { packTier } from '../../src/features/microgreens/packTint';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { track } from '../../src/lib/tracking';
import { useSubPlanQuery, useSubPlansQuery } from '../../src/api/api';

const greenName = (g, lang) => (lang !== 'en' && g?.names?.[lang]) || g?.name || '';

/** One widget card on the night — a titled section that fades up as you scroll. */
function Widget({ title, icon, delay = 0, children }) {
  return (
    <Animated.View
      entering={FadeInDown.delay(delay).duration(360).springify().damping(18)}
      style={{ marginTop: 14 }}
    >
      <Glass tone="dark" radius={radius.lg} innerStyle={styles.widget}>
        <View style={styles.widgetHead}>
          {icon}
          <Label color={DARK.muted}>{title}</Label>
        </View>
        {children}
      </Glass>
    </Animated.View>
  );
}

export default function GreenDetail() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);
  const params = useLocalSearchParams();
  const planId = Array.isArray(params.planId) ? params.planId[0] : params.planId;
  const greenKey = Array.isArray(params.greenKey) ? params.greenKey[0] : params.greenKey;
  const { data, isLoading } = useSubPlanQuery(planId, { skip: !planId });
  const { data: plansData } = useSubPlansQuery();
  const green = useMemo(
    () => (data?.plan?.greens || []).find((g) => g.key === greenKey) || null,
    [data, greenKey],
  );
  // The parent pack's premium tier colour, so a green reads as part of that pack's world.
  const tier = packTier(data?.plan || { id: planId }, plansData?.plans || []);

  // M20: a story card was opened. Business facts only (green key, pack) — no PII. Admin M21 counts
  // opens per green; the weekly agency export picks it up like any other event.
  useEffect(() => {
    if (greenKey) track('mg_card_opened', { green: greenKey, plan: planId || '' });
  }, [greenKey, planId]);

  const Back = (
    <View style={styles.header}>
      <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
        <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
          <ArrowLeft size={20} color={DARK.text} />
        </Glass>
      </Pressy>
      <Label color={DARK.faint}>{t('subWhatsInside', lang).toUpperCase()}</Label>
    </View>
  );

  if (isLoading || !green) {
    return (
      <View style={styles.root}>
        <StatusBar style={focused ? 'light' : 'dark'} />
        <Ambient variant="noir" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
          {Back}
          <Skeleton height={220} radius={radius.xl} style={{ marginTop: 4 }} />
          <Skeleton height={120} radius={radius.lg} style={{ marginTop: 14 }} />
          <Skeleton height={120} radius={radius.lg} style={{ marginTop: 14 }} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar style={focused ? 'light' : 'dark'} />
      <Ambient variant="noir" />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 40,
        }}
        showsVerticalScrollIndicator={false}
      >
        {Back}

        {/* Hero widget — the green, its name and taste over a lit well. */}
        <Animated.View entering={FadeIn.duration(420)} style={styles.heroWrap}>
          <NeonGlow width={360} height={230} color={tier.accent} style={styles.heroGlow} />
          {green.image ? (
            <ProductImage
              uri={green.image}
              name={greenName(green, lang)}
              tint="mint"
              size="fill"
              radius={0}
              renderWidth={960}
            />
          ) : (
            <MicrogreenArt kind="green" item={green} size="fill" radius={0} />
          )}
          <LinearGradient
            colors={['rgba(5,7,5,0.1)', 'transparent', 'rgba(5,7,5,0.92)']}
            locations={[0, 0.42, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.heroText}>
            <Display numberOfLines={2} color={colors.white}>
              {greenName(green, lang)}
            </Display>
            {green.taste ? (
              <View style={[styles.tasteChip, { borderColor: tier.edge }]}>
                <Sprout size={13} color={tier.accent} strokeWidth={2.4} />
                <Small style={{ color: tier.accent, fontWeight: '600' }}>{green.taste}</Small>
              </View>
            ) : null}
          </View>
        </Animated.View>

        {/* The hook — one plain line about this green. */}
        {green.hook ? (
          <Animated.View entering={FadeInDown.delay(20).duration(360).springify().damping(18)}>
            <Text variant="body" style={{ marginTop: 16, lineHeight: 24, color: DARK.text }}>
              {green.hook}
            </Text>
          </Animated.View>
        ) : null}

        {/* Good for — the FSSAI-safe benefit lines. */}
        {green.goodFor && green.goodFor.length ? (
          <Widget
            title={t('subGoodForLabel', lang)}
            icon={<HeartPulse size={16} color={tier.accent} />}
            delay={60}
          >
            {green.goodFor.map((n, i) => (
              <View key={n.v} style={[styles.nRow, i > 0 && styles.nDivider]}>
                <View style={[styles.bullet, { backgroundColor: tier.accent }]} />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" color={DARK.text}>
                    {n.v}
                  </Text>
                  <Small style={{ marginTop: 2, lineHeight: 18, color: DARK.muted }}>{n.d}</Small>
                </View>
              </View>
            ))}
          </Widget>
        ) : null}

        {/* Use it — the dishes it belongs in. Microgreens go in raw, at the end (spec M4). */}
        {green.uses && green.uses.length ? (
          <Widget
            title={t('subTryWith', lang)}
            icon={<UtensilsCrossed size={16} color={tier.accent} />}
            delay={100}
          >
            <View style={styles.chips}>
              {green.uses.map((u) => (
                <View key={u} style={[styles.chip, { borderColor: tier.edge }]}>
                  <Small style={{ color: DARK.text }}>{u}</Small>
                </View>
              ))}
            </View>
            <Small style={{ marginTop: 10, color: DARK.muted }}>{t('subUseItNote', lang)}</Small>
          </Widget>
        ) : null}

        {/* Grown-to-order footer line. */}
        <Animated.View entering={FadeInDown.delay(140).duration(360).springify().damping(18)}>
          <View style={[styles.grownChip, { borderColor: tier.edge }]}>
            <Sprout size={14} color={tier.accent} strokeWidth={2.4} />
            <Small style={{ color: tier.accent, fontWeight: '600' }}>
              {t('subGrownToOrder', lang)}
            </Small>
          </View>
        </Animated.View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  heroWrap: {
    height: 250,
    borderRadius: radius.xl,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    backgroundColor: DARK.bg2,
    ...shadow.glow,
  },
  heroGlow: { position: 'absolute', top: -40, alignSelf: 'center' },
  heroText: { padding: 18 },
  tasteChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 10,
    backgroundColor: DARK.chip,
    borderWidth: 1,
    borderColor: NEON.edge,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  widget: { padding: 16 },
  widgetHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  nRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 6 },
  bullet: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginTop: 7,
    backgroundColor: colors.sprout,
  },
  nDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DARK.hair,
    marginTop: 6,
    paddingTop: 12,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: DARK.chip,
    borderWidth: 1,
    borderColor: NEON.edgeSoft,
  },
  grownChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 18,
    backgroundColor: DARK.chip,
    borderWidth: 1,
    borderColor: NEON.edge,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
});
