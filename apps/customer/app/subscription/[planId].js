import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, Check, Leaf, TriangleAlert } from 'lucide-react-native';
import { Button, Money, Pressy, ProductImage, Skeleton, Small, Text } from '../../src/ui';
import { colors, radius, type } from '../../src/theme';
import { planLight, CHIP_COLORS, greenChipTone } from '../../src/features/microgreens/light';
import { CupHero } from '../../src/features/microgreens/CupHero';
import { MicrogreenArt } from '../../src/features/microgreens/MicrogreenArt';
import { PackImageCarousel, packImages } from '../../src/features/microgreens/PackImageCarousel';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { useSubPlanQuery, useSubPlansQuery } from '../../src/api/api';

/** A green's name in the chosen language, falling back to English. */
const greenName = (g, lang) => (lang !== 'en' && g?.names?.[lang]) || g?.name || '';

/** The short category label over the cup hero, keyed by pack id (Ultimate reuses "all greens"). */
const CAT_KEY = {
  'daily-wellness': 'subCatDailyWellness',
  'immunity-antioxidant': 'subCatImmunity',
  'diabetic-wellness': 'subCatDiabetic',
  'ultimate-wellness': 'subAllGreens',
};

export default function PackDetail() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const lang = useSelector(selectLanguage);
  const { width } = useWindowDimensions();
  const { planId } = useLocalSearchParams();
  const id = Array.isArray(planId) ? planId[0] : planId;
  const { data, isLoading } = useSubPlanQuery(id, { skip: !id });
  // Kept warm so the plans list is cached when the user steps back to the picker.
  useSubPlansQuery();
  const plan = data?.plan;
  // The pack's own calm, editorial light palette, keyed by id. Read every colour from here.
  const L = planLight(plan?.id || id);
  const sizes = useMemo(() => plan?.sizes || [], [plan]);
  const [sizeKey, setSizeKey] = useState(null);
  const chosen = sizes.find((s) => s.key === sizeKey) || sizes[0] || null;

  if (isLoading || !plan) {
    return (
      <View style={[styles.root, { backgroundColor: L.bg }]}>
        <StatusBar style="light" />
        <Skeleton height={Math.round(width * 1.1)} radius={0} />
        <View style={{ padding: 20 }}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Skeleton height={60} radius={radius.lg} style={{ flex: 1 }} />
            <Skeleton height={60} radius={radius.lg} style={{ flex: 1 }} />
            <Skeleton height={60} radius={radius.lg} style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    );
  }

  const catKey = CAT_KEY[plan.id];
  const greenCount = (plan.greens || []).length;
  const heroImages = packImages(plan);
  // Full-bleed cup hero: the cup draws at its natural 390:452 ratio; name reads over the dark base.
  const heroW = width;
  const heroH = Math.min(Math.round(heroW * (452 / 390)), Math.round(width * 1.22));
  // "In this pack" green thumbnails: a 3-up grid inside the content card (screen pad 12·2 + card
  // pad 20·2 = 64, two 10 gaps). Each green shows its photo, or its drawn seedling as the fallback.
  const gThumb = Math.floor((width - 64 - 20) / 3);

  return (
    <View style={[styles.root, { backgroundColor: L.bg }]}>
      <StatusBar style="light" />
      <ScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + 150 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Hero — admin photo wins; otherwise the pack's black cup tile. */}
        <Animated.View
          entering={FadeIn.duration(420)}
          style={[styles.heroWrap, { height: heroH, backgroundColor: L.cup.bg }]}
        >
          {heroImages.length ? (
            <PackImageCarousel images={heroImages} name={plan.name} renderWidth={960} dots={false} />
          ) : (
            <View style={styles.cupFill} pointerEvents="none">
              <CupHero packId={plan.id} width={heroW} height={heroH} />
            </View>
          )}
          {/* Legibility scrim behind the overlaid name. */}
          <LinearGradient
            colors={['rgba(5,11,8,0.25)', 'transparent', 'transparent', 'rgba(5,11,8,0.6)']}
            locations={[0, 0.25, 0.6, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.heroText} pointerEvents="none">
            {catKey ? (
              <View style={[styles.catPill, { backgroundColor: L.cat.bg }]}>
                <Small style={[styles.catPillTxt, { color: L.cat.ink }]}>
                  {t(catKey, lang).toUpperCase()}
                </Small>
              </View>
            ) : null}
            <Text style={[type.hero, { color: colors.white, marginTop: catKey ? 12 : 0 }]} numberOfLines={2}>
              {plan.name}
            </Text>
            {plan.summary ? (
              <Text
                variant="small"
                style={{ color: 'rgba(255,255,255,0.9)', marginTop: 6, lineHeight: 19, maxWidth: 300 }}
              >
                {plan.summary}
              </Text>
            ) : null}
          </View>
        </Animated.View>

        <View style={{ paddingHorizontal: 12, marginTop: -28 }}>
          {/* One white content card holds everything below the hero (artifact layout). */}
          <Animated.View
            entering={FadeInDown.delay(40).duration(360).springify().damping(18)}
            style={[styles.card, { backgroundColor: L.surface, borderColor: L.border }]}
          >
            {/* Pills — grown to order + core greens. */}
            <View style={styles.pillRow}>
              <View style={[styles.infoPill, { backgroundColor: '#EBF3E6' }]}>
                <Leaf size={13} color="#1E7A4C" strokeWidth={2.2} />
                <Small style={[styles.infoPillTxt, { color: '#2C5A1E' }]}>
                  {t('subGrownToOrder', lang)}
                </Small>
              </View>
              <View style={[styles.infoPill, { backgroundColor: L.chip }]}>
                <Small style={[styles.infoPillTxt, { color: L.ink }]}>
                  {t('subCoreGreens', lang, { n: greenCount })}
                </Small>
              </View>
            </View>

            {/* Choose a size — compact pills + a detail line. */}
            <Text variant="bodyMedium" color={L.ink} style={{ marginTop: 18 }}>
              {t('subChooseSize', lang)}
            </Text>
            <View style={styles.sizeRow}>
              {sizes.map((s) => {
                const active = chosen?.key === s.key;
                return (
                  <Pressy
                    key={s.key}
                    style={{ flex: 1 }}
                    haptics="select"
                    onPress={() => setSizeKey(s.key)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={s.label}
                  >
                    <View
                      style={[
                        styles.sizePill,
                        {
                          backgroundColor: active ? L.chip : L.bg,
                          borderColor: active ? L.accent : L.border,
                        },
                      ]}
                    >
                      <Text variant="smallMedium" color={L.ink}>
                        {s.label}
                      </Text>
                      {s.gramsPerWeek != null ? (
                        <Small style={{ marginTop: 2, color: L.ink2 }}>
                          {t('subGramsWeek', lang, { grams: s.gramsPerWeek })}
                        </Small>
                      ) : null}
                    </View>
                  </Pressy>
                );
              })}
            </View>
            {chosen ? (
              <Small style={{ marginTop: 10, color: L.ink2, lineHeight: 17 }}>
                {chosen.label} · {t('subGramsWeek', lang, { grams: chosen.gramsPerWeek })} ·{' '}
                {t('subServingsWeek', lang, { n: chosen.servingsPerWeek })}
              </Small>
            ) : null}

            <View style={[styles.divider, { backgroundColor: L.border }]} />

            {/* In this pack — each green as its own photo (its drawn seedling as the fallback),
                colour-named, opening the green's story on tap. */}
            <Small style={[styles.kicker, { color: L.ink2 }]}>
              {t('subInThisPack', lang).toUpperCase()}
            </Small>
            <View style={styles.greenGrid}>
              {(plan.greens || []).map((g) => {
                const c = CHIP_COLORS[greenChipTone(g.key)];
                return (
                  <Pressy
                    key={g.key}
                    haptics="soft"
                    scale={0.97}
                    accessibilityRole="button"
                    accessibilityLabel={greenName(g, lang)}
                    onPress={() =>
                      router.push({
                        pathname: '/subscription/green',
                        params: { planId: plan.id, greenKey: g.key },
                      })
                    }
                    style={{ width: gThumb }}
                  >
                    <View
                      style={[styles.greenThumb, { width: gThumb, height: gThumb, backgroundColor: c.bg }]}
                    >
                      {g.image ? (
                        <ProductImage
                          uri={g.image}
                          name={greenName(g, lang)}
                          size="fill"
                          radius={0}
                          renderWidth={260}
                          transition={0}
                        />
                      ) : (
                        <MicrogreenArt kind="green" item={g} size="fill" radius={0} onLight />
                      )}
                    </View>
                    <Small
                      style={{ color: c.ink, fontWeight: '500', marginTop: 6 }}
                      numberOfLines={2}
                    >
                      {greenName(g, lang)}
                    </Small>
                  </Pressy>
                );
              })}
            </View>
            {plan.greensProvisional ? (
              <Small style={{ marginTop: 12, color: L.ink2 }}>{t('subGreensVary', lang)}</Small>
            ) : plan.seasonal ? (
              <Small style={{ marginTop: 12, color: L.ink2 }}>{t('subSeasonalNote', lang)}</Small>
            ) : null}

            {/* Benefits — MicroVibe per-pack benefit lines. */}
            {(plan.benefits || []).length ? (
              <View style={[styles.subCard, { borderColor: L.border }]}>
                <Text variant="smallMedium" color={L.ink}>
                  {t('subBenefits', lang)}
                </Text>
                <View style={styles.goodGrid}>
                  {plan.benefits.map((b) => (
                    <View key={b} style={styles.goodItem}>
                      <Check size={15} color={L.accent} strokeWidth={2.6} style={{ marginTop: 1 }} />
                      <Small style={{ flex: 1, color: L.ink2, lineHeight: 17 }}>{b}</Small>
                    </View>
                  ))}
                </View>
                {plan.benefitsNote ? (
                  <Small style={{ marginTop: 10, color: L.ink2, lineHeight: 17 }}>
                    {plan.benefitsNote}
                  </Small>
                ) : null}
              </View>
            ) : null}

            {/* Good for you — a nested checklist card from the pack's nutrition. */}
            {plan.nutrition && (plan.nutrition.whatTheyDo || []).length ? (
              <View style={[styles.subCard, { borderColor: L.border }]}>
                <Text variant="smallMedium" color={L.ink}>
                  {t('subGoodForYou', lang)}
                </Text>
                <View style={styles.goodGrid}>
                  {(plan.nutrition.whatTheyDo || []).map((n) => (
                    <View key={n.nutrient} style={styles.goodItem}>
                      <Check size={15} color={L.accent} strokeWidth={2.6} style={{ marginTop: 1 }} />
                      <Small style={{ flex: 1, color: L.ink2, lineHeight: 17 }}>
                        <Small style={{ color: L.ink }}>{n.nutrient}</Small> — {n.text}
                      </Small>
                    </View>
                  ))}
                </View>
                {plan.nutrition.note ? (
                  <Small style={{ marginTop: 10, color: L.ink2, lineHeight: 17 }}>
                    {plan.nutrition.note}
                  </Small>
                ) : null}
              </View>
            ) : null}

            {/* Keep your greens fresh */}
            {plan.storage && plan.storage.length ? (
              <View style={[styles.subCard, { borderColor: L.border }]}>
                <Text variant="smallMedium" color={L.ink}>
                  {t('subKeepingFresh', lang)}
                </Text>
                <View style={{ marginTop: 10, gap: 8 }}>
                  {plan.storage.map((row) => (
                    <View key={row.label} style={styles.storeRow}>
                      <Small color={L.ink} style={{ width: 88, fontWeight: '600' }}>
                        {row.label}
                      </Small>
                      <Small style={{ flex: 1, color: L.ink2 }}>{row.text}</Small>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* Medicine / warfarin caution */}
            {plan.medicineLine ? (
              <View style={styles.medNote}>
                <TriangleAlert size={18} color="#8A6D1A" strokeWidth={1.8} style={{ marginTop: 1 }} />
                <Small style={{ flex: 1, color: '#6B531A', lineHeight: 18 }}>
                  {plan.medicineLine}
                </Small>
              </View>
            ) : null}
          </Animated.View>
        </View>
      </ScrollView>

      {/* Back button over the hero. */}
      <View style={[styles.backWrap, { top: insets.top + 8 }]}>
        <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
          <View style={styles.backBtn}>
            <ArrowLeft size={20} color={colors.white} />
          </View>
        </Pressy>
      </View>

      {/* Sticky dark-glass Subscribe bar over a fade-scrim into the page bg. */}
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(0,0,0,0)', L.bg]}
        locations={[0, 1]}
        style={styles.scrim}
      />
      <View style={[styles.footerWrap, { paddingBottom: Math.max(insets.bottom, 16) }]}>
        <View style={[styles.bar, { backgroundColor: L.bar.bg }]}>
          <View style={{ flex: 1 }}>
            <Small style={{ color: L.bar.label }}>
              {chosen?.label} · {t('subPerMonthLabel', lang)}
            </Small>
            <Money paise={chosen?.pricePaise || 0} color={L.bar.price} variant="h2" />
          </View>
          <Button
            title={t('subStartPlan', lang)}
            variant="accent"
            size="md"
            full={false}
            accentColor={L.accent}
            accentInk={L.ctaInk}
            disabled={!chosen}
            onPress={() =>
              chosen &&
              router.push({
                pathname: '/subscription/checkout',
                params: { planId: plan.id, sizeKey: chosen.key },
              })
            }
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  heroWrap: { width: '100%', overflow: 'hidden', justifyContent: 'center', alignItems: 'center' },
  cupFill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  heroText: { position: 'absolute', left: 20, right: 20, bottom: 44 },
  catPill: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5 },
  catPillTxt: { fontSize: 10, fontWeight: '700', letterSpacing: 1.2 },

  backWrap: { position: 'absolute', left: 16, zIndex: 5 },
  backBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(14,27,20,0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  card: { padding: 20, borderRadius: radius.xl, borderWidth: 1 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  infoPill: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6 },
  infoPillTxt: { fontWeight: '500' },

  sizeRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  sizePill: {
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    borderWidth: 1.5,
  },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 18 },
  kicker: { letterSpacing: 1.1, fontWeight: '500' },
  greenGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
  greenThumb: {
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(0,0,0,0.06)',
  },

  subCard: {
    marginTop: 18,
    padding: 16,
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  goodGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 11 },
  goodItem: { width: '50%', flexDirection: 'row', gap: 7, paddingRight: 10, marginBottom: 8 },
  storeRow: { flexDirection: 'row', gap: 10 },

  medNote: {
    marginTop: 12,
    flexDirection: 'row',
    gap: 10,
    backgroundColor: '#FBF3E0',
    borderWidth: 1,
    borderColor: '#F4E9B7',
    borderRadius: radius.md,
    padding: 13,
  },

  scrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 150, zIndex: 1 },
  footerWrap: { position: 'absolute', left: 16, right: 16, bottom: 0, zIndex: 2 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 32,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
});
