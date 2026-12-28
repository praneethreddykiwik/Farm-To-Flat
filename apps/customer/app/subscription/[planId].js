import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronRight,
  HeartPulse,
  Info,
  Package,
  Refrigerator,
  Sparkles,
} from 'lucide-react-native';
import {
  Ambient,
  Button,
  Display,
  Glass,
  Label,
  Money,
  Pressy,
  ProductImage,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { colors, radius, shadow } from '../../src/theme';
import { DARK, NEON } from '../../src/features/microgreens/dark';
import { MicrogreenArt } from '../../src/features/microgreens/MicrogreenArt';
import { packTier } from '../../src/features/microgreens/packTint';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { useSubPlanQuery, useSubPlansQuery } from '../../src/api/api';

/** A green's name in the chosen language, falling back to English (same rule as productLabel). */
const greenName = (g, lang) => (lang !== 'en' && g?.names?.[lang]) || g?.name || '';
const asList = (v) => (Array.isArray(v) ? v.join(' · ') : v || '');

/** @param {{ title: string, icon?: any, delay?: number, children: any }} props */
function Section({ title, icon, delay = 0, children }) {
  return (
    <Animated.View
      entering={FadeInDown.delay(delay).duration(360).springify().damping(18)}
      style={{ marginTop: 22 }}
    >
      <View style={styles.sectionHead}>
        {icon}
        <Label color={DARK.muted}>{title}</Label>
      </View>
      {children}
    </Animated.View>
  );
}

export default function PackDetail() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);
  const { planId } = useLocalSearchParams();
  const id = Array.isArray(planId) ? planId[0] : planId;
  const { data, isLoading } = useSubPlanQuery(id, { skip: !id });
  const { data: plansData } = useSubPlansQuery();
  const plan = data?.plan;
  // The pack's premium colour tier (price rank among all packs); its accents wear this colour.
  const tier = packTier(plan || { id }, plansData?.plans || []);
  const sizes = useMemo(() => plan?.sizes || [], [plan]);
  const [sizeKey, setSizeKey] = useState(null);
  // Default to the first size once the pack loads, without clobbering a choice the user made.
  const chosen = sizes.find((s) => s.key === sizeKey) || sizes[0] || null;

  if (isLoading || !plan) {
    return (
      <View style={styles.root}>
        <StatusBar style={focused ? 'light' : 'dark'} />
        <Ambient variant="noir" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
          <View style={styles.header}>
            <Pressy onPress={() => router.back()} haptics="select">
              <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
                <ArrowLeft size={20} color={DARK.text} />
              </Glass>
            </Pressy>
          </View>
          <Skeleton height={28} width={200} />
          <Skeleton height={90} radius={radius.lg} style={{ marginTop: 20 }} />
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 16 }}>
            <Skeleton height={96} radius={radius.lg} style={{ flex: 1 }} />
            <Skeleton height={96} radius={radius.lg} style={{ flex: 1 }} />
            <Skeleton height={96} radius={radius.lg} style={{ flex: 1 }} />
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar style={focused ? 'light' : 'dark'} />
      <Ambient variant="night" />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 140,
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
        </View>

        {/* Photo hero — the pack's own photograph, its name read over a gradient. */}
        <Animated.View entering={FadeIn.duration(420)} style={styles.heroWrap}>
          {plan.image ? (
            <ProductImage
              uri={plan.image}
              name={plan.name}
              tint="mint"
              size="fill"
              radius={0}
              renderWidth={960}
              transition={0}
            />
          ) : (
            <MicrogreenArt kind="pack" item={plan} size="fill" radius={0} />
          )}
          <LinearGradient
            colors={['rgba(5,11,8,0.12)', 'transparent', 'rgba(5,11,8,0.86)']}
            locations={[0, 0.4, 1]}
            style={StyleSheet.absoluteFill}
            pointerEvents="none"
          />
          <View style={styles.heroText}>
            <Display numberOfLines={2} color={colors.white}>
              {plan.name}
            </Display>
            {plan.summary ? (
              <Text
                variant="small"
                style={{ color: 'rgba(255,255,255,0.9)', marginTop: 5, lineHeight: 19 }}
              >
                {plan.summary}
              </Text>
            ) : null}
          </View>
        </Animated.View>

        {/* Bento — the plan at a glance, two tiles on the night. */}
        <Animated.View
          entering={FadeInDown.delay(20).duration(360).springify().damping(18)}
          style={styles.bentoRow}
        >
          <Glass tone="dark" radius={radius.lg} innerStyle={styles.bentoTile}>
            <CalendarClock size={20} color={tier.accent} strokeWidth={1.9} />
            <Small style={{ marginTop: 10, lineHeight: 17, color: DARK.text }}>
              {t('subGrownToOrder', lang)}
            </Small>
          </Glass>
          <Glass tone="dark" radius={radius.lg} innerStyle={styles.bentoTile}>
            <Package size={20} color={tier.accent} strokeWidth={1.9} />
            <Small style={{ marginTop: 10, lineHeight: 17, color: DARK.text }}>
              {t('subFourBoxes', lang)}
            </Small>
          </Glass>
        </Animated.View>

        {/* Size */}
        <Section title={t('subChooseSize', lang)} delay={40}>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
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
                  <Glass
                    tone="dark"
                    radius={radius.lg}
                    style={active ? styles.sizeGlow : undefined}
                    innerStyle={[
                      styles.sizeCard,
                      { borderColor: active ? tier.accent : DARK.hair },
                    ]}
                  >
                    {active ? (
                      <View style={[styles.sizeTick, { backgroundColor: tier.accent }]}>
                        <Check size={13} color={tier.ink} strokeWidth={3} />
                      </View>
                    ) : null}
                    <Label color={active ? tier.accent : DARK.text}>{s.label}</Label>
                    <Small style={{ marginTop: 3, color: DARK.muted }}>
                      {t('subServingsWeek', lang, { n: s.servingsPerWeek })}
                    </Small>
                    <View
                      style={{ flexDirection: 'row', alignItems: 'baseline', gap: 2, marginTop: 8 }}
                    >
                      <Money paise={s.pricePaise} variant="bodyMedium" color={DARK.text} />
                      <Small style={{ color: DARK.muted }}>{t('subPerMonth', lang)}</Small>
                    </View>
                  </Glass>
                </Pressy>
              );
            })}
          </View>
          {chosen ? (
            <Small style={{ marginTop: 10, marginLeft: 2, color: DARK.muted }}>
              {t('subGramsWeek', lang, { grams: chosen.gramsPerWeek })}
            </Small>
          ) : null}
        </Section>

        {/* Greens */}
        <Section
          title={t('subWhatsInside', lang)}
          icon={<Sparkles size={16} color={tier.accent} />}
          delay={80}
        >
          <View style={{ gap: 10, marginTop: 10 }}>
            {(plan.greens || []).map((g) => (
              <Pressy
                key={g.key}
                haptics="soft"
                scale={0.99}
                accessibilityRole="button"
                accessibilityLabel={`${greenName(g, lang)} — ${t('subViewPack', lang)}`}
                onPress={() =>
                  router.push({
                    pathname: '/subscription/green',
                    params: { planId: plan.id, greenKey: g.key },
                  })
                }
              >
                <Glass tone="dark" radius={radius.lg} innerStyle={styles.greenRow}>
                  {g.image ? (
                    <ProductImage
                      uri={g.image}
                      name={greenName(g, lang)}
                      tint="mint"
                      size={66}
                      radius={16}
                    />
                  ) : (
                    <MicrogreenArt kind="green" item={g} size={66} radius={16} />
                  )}
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium" color={DARK.text}>
                      {greenName(g, lang)}
                    </Text>
                    {g.hook ? (
                      <Small style={{ marginTop: 3, lineHeight: 18, color: DARK.muted }}>
                        {g.hook}
                      </Small>
                    ) : null}
                    <View style={{ marginTop: 8, gap: 2 }}>
                      {g.taste ? (
                        <Small style={{ color: DARK.muted }}>
                          <Small color={tier.accent}>{t('subTasteLabel', lang)}:</Small> {g.taste}
                        </Small>
                      ) : null}
                      {g.uses && g.uses.length ? (
                        <Small style={{ color: DARK.muted }}>
                          <Small color={tier.accent}>{t('subTryWith', lang)}:</Small>{' '}
                          {asList(g.uses)}
                        </Small>
                      ) : null}
                    </View>
                  </View>
                  <ChevronRight size={18} color={DARK.faint} style={{ alignSelf: 'center' }} />
                </Glass>
              </Pressy>
            ))}
          </View>
          {plan.greensProvisional ? (
            <Small style={{ marginTop: 10, color: DARK.faint }}>{t('subGreensVary', lang)}</Small>
          ) : null}
        </Section>

        {/* Benefits — the owner's MicroVibe pack claims */}
        {plan.benefits && plan.benefits.length ? (
          <Section
            title={t('subBenefits', lang)}
            icon={<HeartPulse size={16} color={tier.accent} />}
            delay={100}
          >
            <View style={styles.chips}>
              {plan.benefits.map((b) => (
                <View key={b} style={[styles.chip, { borderColor: tier.edge }]}>
                  <Small style={{ color: DARK.text }}>{b}</Small>
                </View>
              ))}
            </View>
            {plan.benefits.some((b) => b.includes('*')) ? (
              <Small style={{ marginTop: 10, color: DARK.faint, lineHeight: 16 }}>
                {t('subBenefitsNote', lang)}
              </Small>
            ) : null}
          </Section>
        ) : null}

        {/* Nutrition */}
        {plan.nutrition ? (
          <Section
            title={t('subWhyGood', lang)}
            icon={<Info size={16} color={tier.accent} />}
            delay={120}
          >
            <Glass tone="dark" radius={radius.lg} innerStyle={{ padding: 16, marginTop: 10 }}>
              {(plan.nutrition.whatTheyDo || []).map((n, i) => (
                <View key={n.nutrient} style={[styles.nRow, i > 0 && styles.nDivider]}>
                  <Text variant="bodyMedium" color={DARK.text}>
                    {n.nutrient}
                  </Text>
                  <Small style={{ marginTop: 2, lineHeight: 18, color: DARK.muted }}>
                    {n.text}
                  </Small>
                </View>
              ))}
              {plan.nutrition.note ? (
                <Small style={{ marginTop: 12, lineHeight: 17, color: DARK.muted }}>
                  {plan.nutrition.note}
                </Small>
              ) : null}
            </Glass>
          </Section>
        ) : null}

        {/* Storage */}
        {plan.storage && plan.storage.length ? (
          <Section
            title={t('subKeepingFresh', lang)}
            icon={<Refrigerator size={16} color={tier.accent} />}
            delay={160}
          >
            <Glass tone="dark" radius={radius.lg} innerStyle={{ padding: 16, marginTop: 10 }}>
              {plan.storage.map((row, i) => (
                <View key={row.label} style={[styles.storeRow, i > 0 && styles.nDivider]}>
                  <Small color={tier.accent} style={{ width: 92 }}>
                    {row.label}
                  </Small>
                  <Small style={{ flex: 1, color: DARK.muted }}>{row.text}</Small>
                </View>
              ))}
              {plan.consumption ? (
                <View style={[styles.storeRow, styles.nDivider]}>
                  <Small color={tier.accent} style={{ width: 92 }}>
                    {t('subPerDay', lang)}
                  </Small>
                  <Small style={{ flex: 1, color: DARK.muted }}>{plan.consumption}</Small>
                </View>
              ) : null}
            </Glass>
          </Section>
        ) : null}

        {/* Medicine line */}
        {plan.medicineLine ? (
          <Animated.View
            entering={FadeInDown.delay(200).duration(360).springify().damping(18)}
            style={{ marginTop: 18 }}
          >
            <Glass tone="dark" radius={radius.lg} innerStyle={styles.medNote}>
              <Small style={{ color: DARK.text, lineHeight: 18 }}>{plan.medicineLine}</Small>
            </Glass>
          </Animated.View>
        ) : null}
      </ScrollView>

      {/* Sticky start footer */}
      <View
        pointerEvents="box-none"
        style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 14) }]}
      >
        <Glass tone="dark" radius={radius.xl} liquid innerStyle={styles.footerInner}>
          <View style={{ flex: 1 }}>
            <Small color="rgba(243,245,239,0.65)">{chosen?.label}</Small>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 3 }}>
              <Money paise={chosen?.pricePaise || 0} color={colors.inkOnDark} variant="h2" />
              <Small color="rgba(243,245,239,0.65)">{t('subPerMonth', lang)}</Small>
            </View>
          </View>
          <Button
            title={t('subStartPlan', lang)}
            variant="accent"
            size="md"
            full={false}
            accentColor={tier.accent}
            accentInk={tier.ink}
            disabled={!chosen}
            onPress={() =>
              chosen &&
              router.push({
                pathname: '/subscription/checkout',
                params: { planId: plan.id, sizeKey: chosen.key },
              })
            }
          />
        </Glass>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 12 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  heroWrap: {
    height: 250,
    borderRadius: radius.xl,
    overflow: 'hidden',
    justifyContent: 'flex-end',
    backgroundColor: DARK.bg2,
  },
  heroText: { padding: 18 },
  bentoRow: { flexDirection: 'row', gap: 12, marginTop: 14 },
  bentoTile: { flex: 1, padding: 16, minHeight: 92, justifyContent: 'space-between' },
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
  greenRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, padding: 12 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 2 },
  sizeCard: { padding: 14, borderWidth: 1.5, minHeight: 96 },
  sizeGlow: { ...shadow.glow },
  sizeTick: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
    ...shadow.glow,
  },
  nRow: { paddingVertical: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  storeRow: { flexDirection: 'row', gap: 10, paddingVertical: 6 },
  nDivider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DARK.hair,
    marginTop: 6,
    paddingTop: 10,
  },
  medNote: { padding: 14 },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 0 },
  footerInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
});
