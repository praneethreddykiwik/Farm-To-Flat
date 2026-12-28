import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, Wallet } from 'lucide-react-native';
import { Ambient, Display, Glass, Label, Pressy, Small, Text } from '../../src/ui';
import { colors, radius } from '../../src/theme';
import { DARK } from '../../src/features/microgreens/dark';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { selectLanguage } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';

/**
 * "How it works" (SPEC A, "How one subscription runs"). A plain, five-step walk-through of the
 * subscription — subscribe → sown → first box in 10 days → weekly → renew — and a payment card
 * (whole month upfront, no cash on delivery, no automatic debit). Reached from the subscription
 * landing and from My subscription (M7). Pure copy; no numbers that imply a health claim.
 */
export default function HowItWorks() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);

  const steps = [
    { t: t('subHow1T', lang), b: t('subHow1B', lang) },
    { t: t('subHow2T', lang), b: t('subHow2B', lang) },
    { t: t('subHow3T', lang), b: t('subHow3B', lang) },
    { t: t('subHow4T', lang), b: t('subHow4B', lang) },
    { t: t('subHow5T', lang), b: t('subHow5B', lang) },
  ];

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
        <View style={styles.header}>
          <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
            <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={DARK.text} />
            </Glass>
          </Pressy>
          <Label color={DARK.faint}>{t('subHowTitle', lang).toUpperCase()}</Label>
        </View>

        <Animated.View entering={FadeInDown.duration(360)}>
          <Display color={DARK.text}>{t('subHowTitle', lang)}</Display>
          <Text variant="body" style={{ marginTop: 10, lineHeight: 22, color: DARK.text }}>
            {t('subHowIntro', lang)}
          </Text>
        </Animated.View>

        <View style={{ marginTop: 18 }}>
          {steps.map((s, i) => (
            <Animated.View
              key={s.t}
              entering={FadeInDown.delay(60 + i * 50).duration(360).springify().damping(18)}
              style={styles.stepRow}
            >
              <View style={styles.stepRail}>
                <View style={styles.stepDot}>
                  <Small style={{ color: colors.night, fontWeight: '700' }}>{String(i + 1)}</Small>
                </View>
                {i < steps.length - 1 ? <View style={styles.stepLine} /> : null}
              </View>
              <View style={styles.stepBody}>
                <Text variant="bodyMedium" color={DARK.text}>
                  {s.t}
                </Text>
                <Small style={{ marginTop: 3, lineHeight: 19, color: DARK.muted }}>{s.b}</Small>
              </View>
            </Animated.View>
          ))}
        </View>

        {/* Payment card (M6 / R11–R14): whole month upfront, no COD, no auto-debit. */}
        <Animated.View entering={FadeInDown.delay(360).duration(360).springify().damping(18)}>
          <Glass tone="dark" radius={radius.lg} innerStyle={styles.payCard}>
            <View style={styles.payHead}>
              <Wallet size={16} color={colors.sprout} />
              <Label color={DARK.muted}>{t('subHowPayT', lang)}</Label>
            </View>
            <Small style={{ lineHeight: 20, color: DARK.text }}>{t('subHowPayB', lang)}</Small>
          </Glass>
        </Animated.View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 14 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  stepRow: { flexDirection: 'row', gap: 14 },
  stepRail: { alignItems: 'center', width: 30 },
  stepDot: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepLine: { flex: 1, width: 2, backgroundColor: DARK.hair, marginVertical: 4 },
  stepBody: { flex: 1, paddingBottom: 22 },
  payCard: { padding: 16, marginTop: 4 },
  payHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
});
