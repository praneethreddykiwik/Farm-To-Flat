import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, HeartPulse, Info, Scale } from 'lucide-react-native';
import { Ambient, Display, Glass, Label, Pressy, Skeleton, Small, Text } from '../../src/ui';
import { radius } from '../../src/theme';
import { DARK } from '../../src/features/microgreens/dark';
import { packTier } from '../../src/features/microgreens/packTint';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { useSubPlanQuery, useSubPlansQuery } from '../../src/api/api';

const greenName = (g, lang) => (lang !== 'en' && g?.names?.[lang]) || g?.name || '';

/** One titled dark card that fades up as you scroll. */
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

/**
 * The microgreens Nutrition screen (SPEC B p4). It carries what the short story cards deliberately
 * leave off: the benefit lines for the four nutrients that clear the FSSAI threshold ("What they
 * do"), the per-100 g amounts for the rest with NO benefit line ("Also inside"), and the by-green
 * amounts. Reached from a "Nutrition" link on each pack page and on My subscription (M7).
 */
export default function NutritionScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);
  const params = useLocalSearchParams();
  const planId = Array.isArray(params.planId) ? params.planId[0] : params.planId;
  const { data, isLoading } = useSubPlanQuery(planId, { skip: !planId });
  const { data: plansData } = useSubPlansQuery();
  const plan = data?.plan || null;
  const nutrition = plan?.nutrition || null;
  const tier = packTier(plan || { id: planId }, plansData?.plans || []);

  // Only greens that carry at least one measured figure get a row in the by-green table.
  const greenRows = useMemo(
    () =>
      (plan?.greens || []).filter(
        (g) => g.nutri && Object.values(g.nutri).some((v) => v && v !== '—'),
      ),
    [plan],
  );

  const Back = (
    <View style={styles.header}>
      <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
        <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
          <ArrowLeft size={20} color={DARK.text} />
        </Glass>
      </Pressy>
      <Label color={DARK.faint}>{t('subNutritionTitle', lang).toUpperCase()}</Label>
    </View>
  );

  if (isLoading || !nutrition) {
    return (
      <View style={styles.root}>
        <StatusBar style={focused ? 'light' : 'dark'} />
        <Ambient variant="noir" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
          {Back}
          <Skeleton height={120} radius={radius.lg} style={{ marginTop: 10 }} />
          <Skeleton height={160} radius={radius.lg} style={{ marginTop: 14 }} />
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

        <Animated.View entering={FadeInDown.duration(360)}>
          <Display color={DARK.text}>{t('subNutritionTitle', lang)}</Display>
          {plan?.name ? <Small style={{ marginTop: 4, color: DARK.muted }}>{plan.name}</Small> : null}
          {nutrition.note ? (
            <Text variant="body" style={{ marginTop: 12, lineHeight: 22, color: DARK.text }}>
              {nutrition.note}
            </Text>
          ) : null}
        </Animated.View>

        {/* What they do — only the nutrients that clear the FSSAI threshold get a benefit line. */}
        {nutrition.whatTheyDo?.length ? (
          <Widget
            title={t('subWhatTheyDo', lang)}
            icon={<HeartPulse size={16} color={tier.accent} />}
            delay={60}
          >
            {nutrition.whatTheyDo.map((n, i) => (
              <View key={n.nutrient} style={[styles.row, i > 0 && styles.divider]}>
                <Text variant="bodyMedium" color={DARK.text}>
                  {n.nutrient}
                </Text>
                <Small style={{ marginTop: 2, lineHeight: 18, color: DARK.muted }}>{n.text}</Small>
                {n.where ? (
                  <Small style={{ marginTop: 2, color: DARK.faint }}>{n.where}</Small>
                ) : null}
              </View>
            ))}
          </Widget>
        ) : null}

        {/* Also inside — amounts only, no benefit line (calcium, iron, protein don't reach the level). */}
        {nutrition.alsoInside?.length ? (
          <Widget
            title={t('subAlsoInside', lang)}
            icon={<Scale size={16} color={tier.accent} />}
            delay={100}
          >
            {nutrition.alsoInside.map((n, i) => (
              <View key={n.nutrient} style={[styles.amtRow, i > 0 && styles.divider]}>
                <Text variant="bodyMedium" color={DARK.text}>
                  {n.nutrient}
                </Text>
                <Small style={{ color: DARK.muted }}>{n.amount}</Small>
              </View>
            ))}
          </Widget>
        ) : null}

        {/* By green, per 100 g — the amounts for each green in this pack. Laid out as wrapping
            nutrient pills (not a fixed table) so nothing ever clips or runs off the edge, on a Pro
            Max or the narrowest Android. A nutrient with no usable figure is simply left out. */}
        {greenRows.length ? (
          <Widget title={t('subByGreen', lang)} icon={<Info size={16} color={tier.accent} />} delay={140}>
            {greenRows.map((g, i) => {
              const pills = [
                [t('subNProtein', lang), g.nutri.protein],
                [t('subNFibre', lang), g.nutri.fibre],
                [t('subNCalcium', lang), g.nutri.calcium],
                [t('subNIron', lang), g.nutri.iron],
              ].filter(([, v]) => v && v !== '—');
              return (
                <View key={g.key} style={[styles.gBlock, i > 0 && styles.divider]}>
                  <Text variant="bodyMedium" color={DARK.text}>
                    {greenName(g, lang)}
                  </Text>
                  <View style={styles.pillWrap}>
                    {pills.map(([label, value]) => (
                      <View key={label} style={styles.pill}>
                        <Small style={{ color: DARK.faint }}>{label} </Small>
                        <Small style={{ color: DARK.text }}>{value}</Small>
                      </View>
                    ))}
                  </View>
                </View>
              );
            })}
          </Widget>
        ) : null}

        {/* FSSAI footnote — why some nutrients show an amount but no benefit line. */}
        {nutrition.fssai ? (
          <Animated.View entering={FadeInDown.delay(180).duration(360)}>
            <Small style={{ marginTop: 16, lineHeight: 17, color: DARK.faint }}>
              {nutrition.fssai}
            </Small>
          </Animated.View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  widget: { padding: 16 },
  widgetHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  row: { paddingVertical: 6 },
  amtRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
  },
  divider: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: DARK.hair,
    marginTop: 6,
    paddingTop: 12,
  },
  // By-green: a green name above a wrapping set of nutrient pills. Wrapping (flexWrap) is the one
  // layout that cannot overflow — on a narrow Android the pills simply flow onto another line.
  gBlock: { paddingVertical: 10 },
  pillWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: DARK.chip,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
});
