import React, { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { StatusBar } from 'expo-status-bar';
import { ArrowLeft, CalendarClock, Leaf, Repeat, Sprout, Ticket } from 'lucide-react-native';
import {
  Ambient,
  Button,
  Display,
  Glass,
  Input,
  Label,
  Money,
  Pressy,
  Small,
  Text,
} from '../../src/ui';
import { LinearGradient } from 'expo-linear-gradient';
import { colors, radius, shadow } from '../../src/theme';
import { DARK, NEON } from '../../src/features/microgreens/dark';
import { NeonGlow } from '../../src/features/microgreens/NeonGlow';
import { packTier } from '../../src/features/microgreens/packTint';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { haptic } from '../../src/lib/haptics';
import { openRazorpay, paymentPathFor } from '../../src/lib/razorpay';
import { PaymentSimulator } from '../../src/components/PaymentSimulator';
import {
  useSubPlanQuery,
  useSubPlansQuery,
  useEnrollSubscriptionMutation,
  useRenewSubscriptionMutation,
  useVerifyPaymentMutation,
} from '../../src/api/api';

/** @param {{ label: string, children: any }} props */
function Row({ label, children }) {
  return (
    <View style={styles.row}>
      <Small style={{ color: DARK.muted }}>{label}</Small>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 3 }}>{children}</View>
    </View>
  );
}

export default function SubscriptionCheckout() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);
  const params = useLocalSearchParams();
  const planId = Array.isArray(params.planId) ? params.planId[0] : params.planId;
  const sizeKey = Array.isArray(params.sizeKey) ? params.sizeKey[0] : params.sizeKey;
  // In renew mode the screen reuses the whole payment flow; it just extends an existing
  // subscription (M9) instead of enrolling a new one.
  const renewId = Array.isArray(params.renewId) ? params.renewId[0] : params.renewId;
  const isRenew = !!renewId;
  const { data } = useSubPlanQuery(planId, { skip: !planId });
  const plan = data?.plan;
  // R20: new enrolments close when we hit the daily/active cap. A renewal is never gated (an
  // existing household keeps its slot); a new household joins the waitlist instead of paying.
  const { data: plansData } = useSubPlansQuery(undefined, { skip: isRenew });
  const capacityOpen = plansData?.capacity?.open !== false;
  // The pack's premium tier colour carries into the review + pay screen.
  const tier = packTier(plan || { id: planId }, plansData?.plans || []);
  const size = useMemo(
    () => (plan?.sizes || []).find((s) => s.key === sizeKey) || null,
    [plan, sizeKey],
  );
  const [enroll] = useEnrollSubscriptionMutation();
  const [renew] = useRenewSubscriptionMutation();
  const [verifyPayment] = useVerifyPaymentMutation();
  const [intent, setIntent] = useState(null);
  const [paying, setPaying] = useState(false);
  // R16: an optional subscription coupon. The code is applied by the server at enrol (the payment
  // sheet then shows the discounted month); a bad code comes back as a COUPON_* error, shown inline.
  const [couponCode, setCouponCode] = useState('');
  const [couponError, setCouponError] = useState(null);
  const simSheet = useRef(null);

  const succeed = () => {
    haptic.success();
    dispatch(showToast({ title: t(isRenew ? 'subRenewed' : 'subStarted', lang), tone: 'success' }));
    router.replace('/subscription/mine');
  };

  // The client result is advisory; the server's /payments/verify (and the webhook) create the
  // subscription when the money is captured. A failed or abandoned payment creates nothing.
  const settle = async (pi, result) => {
    try {
      const res = await verifyPayment({
        paymentId: pi.paymentId,
        razorpayPaymentId: result.paymentId,
        razorpayOrderId: result.razorpayOrderId,
        razorpaySignature: result.signature,
        success: result.success,
      }).unwrap();
      if (!result.success) {
        haptic.error();
        dispatch(showToast({ title: t('paymentDeclinedTitle', lang), tone: 'error' }));
        return;
      }
      if (res?.orphaned) {
        // Money landed but the subscription could not be started — it is safe in the wallet.
        haptic.warning();
        dispatch(showToast({ title: t('subToWallet', lang), tone: 'neutral' }));
        router.replace('/(tabs)/wallet');
        return;
      }
      succeed();
    } catch (e) {
      haptic.error();
      dispatch(showToast({ title: e?.message || t('subActionFailed', lang), tone: 'error' }));
    } finally {
      setPaying(false);
    }
  };

  const start = async () => {
    if (!planId || !sizeKey || paying) return;
    setPaying(true);
    setCouponError(null);
    try {
      const code = couponCode.trim();
      const res = isRenew
        ? await renew(renewId).unwrap()
        : await enroll({ planId, sizeKey, ...(code ? { couponCode: code } : {}) }).unwrap();
      if (res?.waitlisted) {
        // At capacity — no money was taken; the household is on the waitlist (R20).
        haptic.success();
        dispatch(showToast({ title: t('subWaitlisted', lang), tone: 'success' }));
        router.replace('/subscription/mine');
        setPaying(false);
        return;
      }
      const pi = res.paymentIntent;
      if (!pi) {
        succeed();
        setPaying(false);
        return;
      }
      setIntent(pi);
      const path = paymentPathFor(pi);
      if (path === 'native') {
        try {
          const r = await openRazorpay(pi);
          await settle(pi, {
            success: true,
            paymentId: r.razorpay_payment_id,
            razorpayOrderId: r.razorpay_order_id,
            signature: r.razorpay_signature,
          });
        } catch {
          // Sheet closed, cancelled or declined — nothing was created. Tell the server it did not
          // succeed so the intent is released, and let the customer try again.
          await settle(pi, { success: false });
        }
      } else if (path === 'simulated') {
        setTimeout(() => simSheet.current?.present(), 200);
      } else {
        haptic.error();
        dispatch(showToast({ title: t('paymentUnavailableTitle', lang), tone: 'error' }));
        setPaying(false);
      }
    } catch (e) {
      haptic.error();
      // A rejected coupon belongs on the field, not in a toast that hides which code was wrong.
      if (e?.code && String(e.code).startsWith('COUPON')) {
        setCouponError(e.message || t('subCouponRejected', lang));
      } else {
        dispatch(showToast({ title: e?.message || t('subActionFailed', lang), tone: 'error' }));
      }
      setPaying(false);
    }
  };

  return (
    <View style={styles.root}>
      <StatusBar style={focused ? 'light' : 'dark'} />
      <Ambient variant="noir" />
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
          <Display color={DARK.text}>
            {t(isRenew ? 'subRenewReviewTitle' : 'subReviewTitle', lang)}
          </Display>
        </View>

        <Animated.View
          entering={FadeInDown.duration(360).springify().damping(18)}
          style={styles.summaryWrap}
        >
          <NeonGlow width={360} height={210} color={tier.accent} style={styles.summaryGlow} />
          <Glass
            tone="dark"
            radius={radius.lg}
            style={styles.summaryCard}
            innerStyle={{ padding: 16, overflow: 'hidden' }}
          >
            <LinearGradient
              colors={NEON.sheen}
              start={{ x: 0, y: 0 }}
              end={{ x: 0.6, y: 1 }}
              style={styles.summarySheen}
              pointerEvents="none"
            />
            <Row label={t('subPlanLabel', lang)}>
              <Text variant="bodyMedium" color={DARK.text}>
                {plan?.name || '—'}
              </Text>
            </Row>
            <View style={styles.divider} />
            <Row label={t('subSizeLabel', lang)}>
              <Text variant="bodyMedium" color={DARK.text}>
                {size
                  ? `${size.label} · ${t('subServingsWeek', lang, { n: size.servingsPerWeek })}`
                  : '—'}
              </Text>
            </Row>
            <View style={styles.divider} />
            <Row label={t('subPerMonthLabel', lang)}>
              <Money paise={size?.pricePaise || 0} variant="h3" color={DARK.text} />
            </Row>
          </Glass>
          <View style={[styles.grownChip, { borderColor: tier.edge }]}>
            <Sprout size={14} color={tier.accent} strokeWidth={2.4} />
            <Small style={[styles.grownChipTxt, { color: tier.accent }]}>
              {t('subGrownToOrder', lang)}
            </Small>
          </View>
        </Animated.View>

        <Animated.View
          entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
          style={{ marginTop: 18 }}
        >
          <Label color={DARK.muted} style={{ marginBottom: 8 }}>
            {t('subHowItWorks', lang)}
          </Label>
          <Glass tone="dark" radius={radius.lg} innerStyle={{ padding: 16 }}>
            <View style={styles.hiwRow}>
              <Repeat size={18} color={tier.accent} />
              <Small style={{ flex: 1, lineHeight: 18, color: DARK.muted }}>
                {t('subHowItWorksBody', lang)}
              </Small>
            </View>
            <View style={[styles.hiwRow, { marginTop: 12 }]}>
              <CalendarClock size={18} color={tier.accent} />
              <Small style={{ flex: 1, lineHeight: 18, color: DARK.muted }}>
                {t('subRhythm', lang)}
              </Small>
            </View>
          </Glass>
        </Animated.View>

        {!isRenew ? (
          <Animated.View
            entering={FadeInDown.delay(100).duration(360).springify().damping(18)}
            style={{ marginTop: 16 }}
          >
            <Label color={DARK.muted} style={{ marginBottom: 8 }}>
              {t('subCouponLabel', lang)}
            </Label>
            <Input
              value={couponCode}
              onChangeText={(v) => {
                setCouponCode(
                  v
                    .toUpperCase()
                    .replace(/[^A-Z0-9-]/g, '')
                    .slice(0, 24),
                );
                setCouponError(null);
              }}
              placeholder="MGSUB-XXXX"
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={24}
              mono
              error={couponError}
              leading={<Ticket size={18} color={colors.ink3} />}
              returnKeyType="done"
            />
            <Small style={{ marginTop: 6, color: DARK.muted }}>{t('subCouponHint', lang)}</Small>
          </Animated.View>
        ) : null}

        <Animated.View
          entering={FadeInDown.delay(120).duration(360).springify().damping(18)}
          style={{ marginTop: 16 }}
        >
          <Glass tone="dark" radius={radius.lg} innerStyle={styles.note}>
            <Leaf size={16} color={tier.accent} />
            <Small style={{ flex: 1, lineHeight: 18, color: DARK.muted }}>
              {t(capacityOpen ? 'subPaymentSetupNote' : 'subWaitlistNote', lang)}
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
            title={t(
              isRenew ? 'subRenewConfirm' : capacityOpen ? 'subConfirmStart' : 'subJoinWaitlist',
              lang,
            )}
            variant="accent"
            size="md"
            full={false}
            accentColor={tier.accent}
            accentInk={tier.ink}
            loading={paying}
            disabled={!plan || !size || paying}
            onPress={start}
          />
        </Glass>
      </View>

      <PaymentSimulator
        ref={simSheet}
        intent={intent}
        onResult={(r) => intent && settle(intent, r)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: DARK.hair,
    marginVertical: 6,
  },
  summaryWrap: { position: 'relative' },
  summaryGlow: { position: 'absolute', top: -46, alignSelf: 'center' },
  summaryCard: { ...shadow.glow },
  summarySheen: { position: 'absolute', top: 0, left: 0, right: 0, height: '70%' },
  grownChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 12,
    backgroundColor: DARK.chip,
    borderWidth: 1,
    borderColor: NEON.edge,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  grownChipTxt: { color: colors.sprout, fontWeight: '600' },
  hiwRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 14,
  },
  footer: { position: 'absolute', left: 16, right: 16, bottom: 0 },
  footerInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
});
