import React, { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { StatusBar } from 'expo-status-bar';
import {
  ArrowLeft,
  CalendarClock,
  Check,
  Leaf,
  Repeat,
  Sprout,
  Ticket,
} from 'lucide-react-native';
import {
  Button,
  Display,
  Input,
  Label,
  Money,
  Pressy,
  Small,
  Text,
} from '../../src/ui';
import { LinearGradient } from 'expo-linear-gradient';
import { radius } from '../../src/theme';
import { planLight } from '../../src/features/microgreens/light';
import { PackImageCarousel, packImages } from '../../src/features/microgreens/PackImageCarousel';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { haptic } from '../../src/lib/haptics';
import { formatDateShort, dayShort } from '../../src/lib/dates';
import { openRazorpay, paymentPathFor } from '../../src/lib/razorpay';
import { PaymentSimulator } from '../../src/components/PaymentSimulator';
import {
  useSubPlanQuery,
  useSubPlansQuery,
  useEnrollSubscriptionMutation,
  useRenewSubscriptionMutation,
  useVerifyPaymentMutation,
} from '../../src/api/api';

/** @param {{ label: string, ink2: string, children: any }} props */
function Row({ label, ink2, children }) {
  return (
    <View style={styles.row}>
      <Small style={{ color: ink2 }}>{label}</Small>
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
  // The pack's light per-plan palette carries into the review + pay screen (light-mode redesign).
  const L = planLight(plan?.id || planId);
  const size = useMemo(
    () => (plan?.sizes || []).find((s) => s.key === sizeKey) || null,
    [plan, sizeKey],
  );
  // M5: the dates this household gets if it subscribes today — stated before payment. Not shown in
  // renew mode (that extends an existing subscription on its own dates).
  const schedule = !isRenew ? plan?.schedule : null;
  const [enroll] = useEnrollSubscriptionMutation();
  const [renew] = useRenewSubscriptionMutation();
  const [verifyPayment] = useVerifyPaymentMutation();
  const [intent, setIntent] = useState(null);
  const [paying, setPaying] = useState(false);
  // R16: an optional subscription coupon. The code is applied by the server at enrol (the payment
  // sheet then shows the discounted month); a bad code comes back as a COUPON_* error, shown inline.
  const [couponCode, setCouponCode] = useState('');
  const [couponError, setCouponError] = useState(null);
  // A new enrolment must tick the consent box before the Start button does anything (not asked on a
  // renewal — the household already agreed when they first enrolled).
  const [agreed, setAgreed] = useState(false);
  const simSheet = useRef(null);
  const heroImages = packImages(plan);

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
    // New enrolments must accept the terms first; a renewal skips the gate.
    if (!isRenew && !agreed) {
      haptic.warning();
      dispatch(showToast({ title: t('subTermsRequired', lang), tone: 'neutral' }));
      return;
    }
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

  const cardStyle = { backgroundColor: L.surface, borderColor: L.border };

  return (
    <View style={[styles.root, { backgroundColor: L.bg }]}>
      <StatusBar style="dark" />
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
            <View style={[styles.iconBtn, { backgroundColor: L.surface, borderColor: L.border }]}>
              <ArrowLeft size={20} color={L.ink} />
            </View>
          </Pressy>
          <Display color={L.ink}>
            {t(isRenew ? 'subRenewReviewTitle' : 'subReviewTitle', lang)}
          </Display>
        </View>

        <Animated.View entering={FadeInDown.duration(360).springify().damping(18)}>
          {heroImages.length ? (
            <View style={[styles.hero, { borderColor: L.border }]}>
              <PackImageCarousel
                images={heroImages}
                name={plan?.name}
                renderWidth={720}
                dots={heroImages.length > 1}
              />
            </View>
          ) : null}
          <View style={[styles.card, styles.summaryCard, cardStyle]}>
            {/* A hairline of the pack accent ties the summary to its plan colour. */}
            <View style={[styles.accentBar, { backgroundColor: L.accent }]} />
            <Row label={t('subPlanLabel', lang)} ink2={L.ink2}>
              <Text variant="bodyMedium" color={L.ink}>
                {plan?.name || '—'}
              </Text>
            </Row>
            <View style={[styles.divider, { backgroundColor: L.border }]} />
            <Row label={t('subSizeLabel', lang)} ink2={L.ink2}>
              <Text variant="bodyMedium" color={L.ink}>
                {size
                  ? `${size.label} · ${t('subServingsWeek', lang, { n: size.servingsPerWeek })}`
                  : '—'}
              </Text>
            </Row>
            <View style={[styles.divider, { backgroundColor: L.border }]} />
            <Row label={t('subPerMonthLabel', lang)} ink2={L.ink2}>
              <Money paise={size?.pricePaise || 0} variant="h3" color={L.ink} />
            </Row>
          </View>
          <View style={[styles.grownChip, { backgroundColor: L.chip, borderColor: L.border }]}>
            <Sprout size={14} color={L.accent} strokeWidth={2.4} />
            <Small style={[styles.grownChipTxt, { color: L.ink }]}>
              {t('subGrownToOrder', lang)}
            </Small>
          </View>
          {!isRenew ? (
            <View style={[styles.priorityRow, { backgroundColor: L.chip, borderColor: L.border }]}>
              <CalendarClock size={16} color={L.accent} />
              <Small style={{ flex: 1, lineHeight: 18, color: L.ink }}>
                {t('subPriorityLead', lang)}
              </Small>
            </View>
          ) : null}
        </Animated.View>

        {schedule?.firstDate ? (
          <Animated.View
            entering={FadeInDown.delay(50).duration(360).springify().damping(18)}
            style={{ marginTop: 16 }}
          >
            <Glass tone="dark" radius={radius.lg} innerStyle={{ padding: 16 }}>
              <View style={styles.hiwRow}>
                <CalendarClock size={18} color={tier.accent} />
                <View style={{ flex: 1 }}>
                  <Text variant="bodyMedium" color={DARK.text}>
                    {t('subFirstBoxArrives', lang, {
                      date: formatDateShort(schedule.firstDate, lang),
                    })}
                  </Text>
                  <Small style={{ marginTop: 2, color: DARK.muted }}>
                    {t('subThenEvery', lang, {
                      day: dayShort(schedule.firstDate, lang),
                      n: schedule.boxes,
                    })}
                  </Small>
                </View>
              </View>
              <View style={styles.dateChips}>
                {(schedule.dates || []).map((d, i) => (
                  <View key={d} style={[styles.dateChip, { borderColor: tier.edge }]}>
                    <Small
                      style={{
                        color: i === 0 ? tier.accent : DARK.muted,
                        fontWeight: i === 0 ? '700' : '500',
                      }}
                    >
                      {formatDateShort(d, lang)}
                    </Small>
                  </View>
                ))}
              </View>
            </Glass>
          </Animated.View>
        ) : null}

        <Animated.View
          entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
          style={{ marginTop: 18 }}
        >
          <Label color={L.ink2} style={{ marginBottom: 8 }}>
            {t('subHowItWorks', lang)}
          </Label>
          <View style={[styles.card, cardStyle]}>
            <View style={styles.hiwRow}>
              <Repeat size={18} color={L.accent} />
              <Small style={{ flex: 1, lineHeight: 18, color: L.ink2 }}>
                {t('subHowItWorksBody', lang)}
              </Small>
            </View>
            <View style={[styles.hiwRow, { marginTop: 12 }]}>
              <CalendarClock size={18} color={L.accent} />
              <Small style={{ flex: 1, lineHeight: 18, color: L.ink2 }}>
                {t('subRhythm', lang)}
              </Small>
            </View>
          </View>
        </Animated.View>

        {!isRenew ? (
          <Animated.View
            entering={FadeInDown.delay(100).duration(360).springify().damping(18)}
            style={{ marginTop: 16 }}
          >
            <Label color={L.ink2} style={{ marginBottom: 8 }}>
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
              leading={<Ticket size={18} color={L.ink2} />}
              returnKeyType="done"
            />
            <Small style={{ marginTop: 6, color: L.ink2 }}>{t('subCouponHint', lang)}</Small>
          </Animated.View>
        ) : null}

        {!isRenew ? (
          <Animated.View
            entering={FadeInDown.delay(110).duration(360).springify().damping(18)}
            style={{ marginTop: 16 }}
          >
            <Label color={L.ink2} style={{ marginBottom: 8 }}>
              {t('subTermsTitle', lang)}
            </Label>
            <View style={[styles.card, cardStyle]}>
              {['subTerm1', 'subTerm2', 'subTerm3', 'subTerm4'].map((k) => (
                <View key={k} style={styles.termRow}>
                  <View style={[styles.termDot, { backgroundColor: L.accent }]} />
                  <Small style={{ flex: 1, lineHeight: 18, color: L.ink2 }}>{t(k, lang)}</Small>
                </View>
              ))}
              <Pressy
                onPress={() => setAgreed((v) => !v)}
                haptics="select"
                accessibilityRole="checkbox"
                accessibilityState={{ checked: agreed }}
                accessibilityLabel={t('subConsent', lang)}
              >
                <View style={[styles.consentRow, { borderTopColor: L.border }]}>
                  <View
                    style={[
                      styles.checkbox,
                      {
                        borderColor: agreed ? L.accent : L.border,
                        backgroundColor: agreed ? L.accent : 'transparent',
                      },
                    ]}
                  >
                    {agreed ? <Check size={14} color={L.ctaInk} strokeWidth={3} /> : null}
                  </View>
                  <Small style={{ flex: 1, lineHeight: 18, color: L.ink }}>
                    {t('subConsent', lang)}
                  </Small>
                </View>
              </Pressy>
            </View>
          </Animated.View>
        ) : null}

        <Animated.View
          entering={FadeInDown.delay(120).duration(360).springify().damping(18)}
          style={{ marginTop: 16 }}
        >
          <View style={[styles.card, styles.note, cardStyle]}>
            <Leaf size={16} color={L.accent} />
            <Small style={{ flex: 1, lineHeight: 18, color: L.ink2 }}>
              {t(capacityOpen ? 'subPaymentSetupNote' : 'subWaitlistNote', lang)}
            </Small>
          </View>
        </Animated.View>
      </ScrollView>

      {/* Scrim — sits UNDER the pay bar; content scrolls behind it and fades into the page bg. */}
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(0,0,0,0)', L.bg]}
        locations={[0, 1]}
        style={styles.scrim}
      />
      <View
        pointerEvents="box-none"
        style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}
      >
        <View style={[styles.bar, { backgroundColor: L.bar.bg }]}>
          <View style={{ flex: 1 }}>
            <Small style={{ color: L.bar.label }}>
              {t(capacityOpen ? 'subTotalToday' : 'subPerMonthLabel', lang)}
            </Small>
            <Money paise={size?.pricePaise || 0} color={L.bar.price} variant="h2" />
          </View>
          <Button
            title={t(
              isRenew ? 'subRenewConfirm' : capacityOpen ? 'subConfirmStart' : 'subJoinWaitlist',
              lang,
            )}
            variant="accent"
            size="md"
            full={false}
            accentColor={L.accent}
            accentInk={L.ctaInk}
            loading={paying}
            disabled={!plan || !size || paying || (!isRenew && !agreed)}
            onPress={start}
          />
        </View>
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
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  hero: {
    height: 168,
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
    marginBottom: 14,
  },
  summaryCard: { overflow: 'hidden' },
  accentBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 3,
  },
  priorityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  termRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 6 },
  termDot: { width: 6, height: 6, borderRadius: 3, marginTop: 6 },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    marginTop: 10,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grownChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 12,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  grownChipTxt: { fontWeight: '600' },
  hiwRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  dateChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  dateChip: {
    borderWidth: 1,
    borderColor: NEON.edge,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
    paddingVertical: 6,
    backgroundColor: DARK.chip,
  },
  note: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 14,
  },
  scrim: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 150, zIndex: 1 },
  footer: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    zIndex: 2,
    paddingTop: 12,
  },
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
