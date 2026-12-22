import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, CalendarClock, Leaf, Repeat } from 'lucide-react-native';
import { Ambient, Button, Display, Glass, Label, Money, Pressy, Small, Text } from '../../src/ui';
import { colors, radius } from '../../src/theme';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { formatDateShort } from '../../src/lib/dates';
import { haptic } from '../../src/lib/haptics';
import { useSubPlanQuery, useEnrollSubscriptionMutation } from '../../src/api/api';

/** @param {{ label: string, children: any }} props */
function Row({ label, children }) {
  return (
    <View style={styles.row}>
      <Small muted>{label}</Small>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 3 }}>{children}</View>
    </View>
  );
}

export default function SubscriptionCheckout() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const lang = useSelector(selectLanguage);
  const params = useLocalSearchParams();
  const planId = Array.isArray(params.planId) ? params.planId[0] : params.planId;
  const sizeKey = Array.isArray(params.sizeKey) ? params.sizeKey[0] : params.sizeKey;
  const { data } = useSubPlanQuery(planId, { skip: !planId });
  const plan = data?.plan;
  const size = useMemo(
    () => (plan?.sizes || []).find((s) => s.key === sizeKey) || null,
    [plan, sizeKey],
  );
  const [enroll, { isLoading }] = useEnrollSubscriptionMutation();

  const start = async () => {
    if (!planId || !sizeKey || isLoading) return;
    try {
      const res = await enroll({ planId, sizeKey }).unwrap();
      const sub = res.subscription;
      haptic.success();
      dispatch(
        showToast({
          title: t('subStarted', lang),
          message: sub?.nextDeliveryDate
            ? t('subStartedBody', lang, { date: formatDateShort(sub.nextDeliveryDate) })
            : undefined,
          tone: 'success',
        }),
      );
      router.replace('/subscription/mine');
    } catch (e) {
      haptic.error();
      dispatch(showToast({ title: e?.message || t('subActionFailed', lang), tone: 'error' }));
    }
  };

  return (
    <View style={styles.root}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 140,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Pressy onPress={() => router.back()} haptics="select" accessibilityLabel={t('back', lang)}>
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          <Display>{t('subReviewTitle', lang)}</Display>
        </View>

        <Animated.View entering={FadeInDown.duration(360).springify().damping(18)}>
          <Glass radius={radius.lg} innerStyle={{ padding: 16 }}>
            <Row label={t('subPlanLabel', lang)}>
              <Text variant="bodyMedium">{plan?.name || '—'}</Text>
            </Row>
            <View style={styles.divider} />
            <Row label={t('subSizeLabel', lang)}>
              <Text variant="bodyMedium">
                {size ? `${size.label} · ${t('subServingsWeek', lang, { n: size.servingsPerWeek })}` : '—'}
              </Text>
            </Row>
            <View style={styles.divider} />
            <Row label={t('subPerMonthLabel', lang)}>
              <Money paise={size?.pricePaise || 0} variant="h3" />
            </Row>
          </Glass>
        </Animated.View>

        <Animated.View
          entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
          style={{ marginTop: 18 }}
        >
          <Label style={{ marginBottom: 8 }}>{t('subHowItWorks', lang)}</Label>
          <Glass radius={radius.lg} innerStyle={{ padding: 16 }}>
            <View style={styles.hiwRow}>
              <Repeat size={18} color={colors.leafDeep} />
              <Small muted style={{ flex: 1, lineHeight: 18 }}>
                {t('subHowItWorksBody', lang)}
              </Small>
            </View>
            <View style={[styles.hiwRow, { marginTop: 12 }]}>
              <CalendarClock size={18} color={colors.leafDeep} />
              <Small muted style={{ flex: 1, lineHeight: 18 }}>
                {t('subRhythm', lang)}
              </Small>
            </View>
          </Glass>
        </Animated.View>

        <Animated.View
          entering={FadeInDown.delay(120).duration(360).springify().damping(18)}
          style={{ marginTop: 16 }}
        >
          <Glass radius={radius.lg} innerStyle={styles.note}>
            <Leaf size={16} color={colors.leafDeep} />
            <Small muted style={{ flex: 1, lineHeight: 18 }}>
              {t('subPaymentSetupNote', lang)}
            </Small>
          </Glass>
        </Animated.View>
      </ScrollView>

      <View
        pointerEvents="box-none"
        style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 14) }]}
      >
        <Glass tone="dark" radius={radius.xl} liquid innerStyle={styles.footerInner}>
          <View style={{ flex: 1 }}>
            <Small color="rgba(243,245,239,0.65)">{t('subPerMonthLabel', lang)}</Small>
            <Money paise={size?.pricePaise || 0} color={colors.inkOnDark} variant="h2" />
          </View>
          <Button
            title={t('subConfirmStart', lang)}
            variant="accent"
            size="md"
            full={false}
            loading={isLoading}
            disabled={!plan || !size || isLoading}
            onPress={start}
          />
        </Glass>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 6 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.hairline, marginVertical: 6 },
  hiwRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 14, backgroundColor: 'rgba(166,227,192,0.16)' },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 0 },
  footerInner: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 14 },
});
