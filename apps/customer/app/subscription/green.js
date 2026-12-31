import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, HeartPulse, Sprout, UtensilsCrossed } from 'lucide-react-native';
import {
  Hero,
  Label,
  Pressy,
  ProductImage,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { radius } from '../../src/theme';
import { planLight } from '../../src/features/microgreens/light';
import { MicrogreenArt } from '../../src/features/microgreens/MicrogreenArt';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { useSubPlanQuery } from '../../src/api/api';

const greenName = (g, lang) => (lang !== 'en' && g?.names?.[lang]) || g?.name || '';

/** One titled section — a white card on the light page that fades up as you scroll. */
function Widget({ title, icon, delay = 0, L, children }) {
  return (
    <Animated.View
      entering={FadeInDown.delay(delay).duration(360).springify().damping(18)}
      style={{ marginTop: 14 }}
    >
      <View style={[styles.widget, { backgroundColor: L.surface, borderColor: L.border }]}>
        <View style={styles.widgetHead}>
          {icon}
          <Label color={L.ink2}>{title}</Label>
        </View>
        {children}
      </View>
    </Animated.View>
  );
}

export default function GreenDetail() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lang = useSelector(selectLanguage);
  const params = useLocalSearchParams();
  const planId = Array.isArray(params.planId) ? params.planId[0] : params.planId;
  const greenKey = Array.isArray(params.greenKey) ? params.greenKey[0] : params.greenKey;
  const { data, isLoading } = useSubPlanQuery(planId, { skip: !planId });
  const green = useMemo(
    () => (data?.plan?.greens || []).find((g) => g.key === greenKey) || null,
    [data, greenKey],
  );
  // The parent pack's light palette, so a green reads as part of that pack's world.
  const L = planLight(data?.plan?.id || planId);

  const Back = (
    <View style={styles.header}>
      <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
        <View style={[styles.iconBtn, { backgroundColor: L.surface, borderColor: L.border }]}>
          <ArrowLeft size={20} color={L.ink} />
        </View>
      </Pressy>
      <Label color={L.ink2}>{t('subWhatsInside', lang).toUpperCase()}</Label>
    </View>
  );

  if (isLoading || !green) {
    return (
      <View style={[styles.root, { backgroundColor: L.bg }]}>
        <StatusBar style="dark" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
          {Back}
          <Skeleton height={250} radius={radius.xl} style={{ marginTop: 4 }} />
          <Skeleton height={120} radius={radius.lg} style={{ marginTop: 14 }} />
          <Skeleton height={120} radius={radius.lg} style={{ marginTop: 14 }} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: L.bg }]}>
      <StatusBar style="dark" />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 40,
        }}
        showsVerticalScrollIndicator={false}
      >
        {Back}

        {/* Hero — the green on its soft cream card, with its name and taste. */}
        <Animated.View
          entering={FadeIn.duration(420)}
          style={[styles.heroWrap, { backgroundColor: L.surface, borderColor: L.border }]}
        >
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
            <MicrogreenArt kind="green" item={green} size="fill" radius={0} onLight />
          )}
          {/* A light scrim so the name reads over the art's foot. */}
          <LinearGradient
            colors={['rgba(255,255,255,0)', L.surface]}
            locations={[0.4, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.heroText}>
            <Hero numberOfLines={2} color={L.ink}>
              {greenName(green, lang)}
            </Hero>
            {green.taste ? (
              <View style={[styles.tasteChip, { backgroundColor: L.chip, borderColor: L.accent }]}>
                <Sprout size={13} color={L.accent} strokeWidth={2.4} />
                <Text variant="smallMedium" color={L.ink}>
                  {green.taste}
                </Text>
              </View>
            ) : null}
          </View>
        </Animated.View>

        {/* The hook — one plain line about this green. */}
        {green.hook ? (
          <Animated.View entering={FadeInDown.delay(20).duration(360).springify().damping(18)}>
            <Text variant="body" style={{ marginTop: 16, lineHeight: 24 }} color={L.ink}>
              {green.hook}
            </Text>
          </Animated.View>
        ) : null}

        {/* Good for you — the FSSAI-safe benefit lines. */}
        {green.goodFor && green.goodFor.length ? (
          <Widget
            title={t('subGoodForLabel', lang)}
            icon={<HeartPulse size={16} color={L.accent} />}
            delay={60}
            L={L}
          >
            {green.goodFor.map((n, i) => (
              <View key={n.v} style={[styles.nRow, i > 0 && { ...styles.nDivider, borderTopColor: L.border }]}>
                <View style={[styles.bullet, { backgroundColor: L.accent }]} />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" color={L.ink}>
                    {n.v}
                  </Text>
                  <Small style={{ marginTop: 2, lineHeight: 18 }} color={L.ink2}>
                    {n.d}
                  </Small>
                </View>
              </View>
            ))}
          </Widget>
        ) : null}

        {/* Try with — the dishes it belongs in. */}
        {green.uses && green.uses.length ? (
          <Widget
            title={t('subTryWith', lang)}
            icon={<UtensilsCrossed size={16} color={L.accent} />}
            delay={100}
            L={L}
          >
            <View style={styles.chips}>
              {green.uses.map((u) => (
                <View key={u} style={[styles.chip, { backgroundColor: L.chip }]}>
                  <Text variant="smallMedium" color={L.ink}>
                    {u}
                  </Text>
                </View>
              ))}
            </View>
          </Widget>
        ) : null}

        {/* Grown-to-order footer line. */}
        <Animated.View entering={FadeInDown.delay(140).duration(360).springify().damping(18)}>
          <View style={[styles.grownChip, { backgroundColor: L.chip, borderColor: L.accent }]}>
            <Sprout size={14} color={L.accent} strokeWidth={2.4} />
            <Text variant="smallMedium" color={L.ink}>
              {t('subGrownToOrder', lang)}
            </Text>
          </View>
        </Animated.View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroWrap: {
    height: 250,
    borderRadius: radius.xl,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    borderWidth: 1,
  },
  heroText: { padding: 18 },
  tasteChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 10,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  widget: { padding: 16, borderRadius: radius.lg, borderWidth: 1 },
  widgetHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  nRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 6 },
  bullet: {
    width: 7,
    height: 7,
    borderRadius: 4,
    marginTop: 7,
  },
  nDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 6,
    paddingTop: 12,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 999,
  },
  grownChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 18,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
});
