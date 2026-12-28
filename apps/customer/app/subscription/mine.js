import React, { useRef } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import {
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronRight,
  Info,
  PauseCircle,
  PlayCircle,
  Settings2,
  SkipForward,
  Sprout,
  Ticket,
  Trash2,
} from 'lucide-react-native';
import {
  Ambient,
  Button,
  Display,
  EmptyState,
  Glass,
  Label,
  Money,
  Mono,
  Pressy,
  Sheet,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { colors, radius, shadow } from '../../src/theme';
import { DARK, NEON } from '../../src/features/microgreens/dark';
import { NeonGlow } from '../../src/features/microgreens/NeonGlow';
import { packTier } from '../../src/features/microgreens/packTint';
import { useScreenFocused } from '../../src/hooks/useScreenFocused';
import { selectLanguage, showToast } from '../../src/features/ui/uiSlice';
import { t } from '../../src/lib/i18n';
import { formatDateShort } from '../../src/lib/dates';
import { haptic } from '../../src/lib/haptics';
import {
  useMySubscriptionsQuery,
  useSubPlanQuery,
  useSubPlansQuery,
  useUpdateSubscriptionMutation,
  useCancelSubscriptionMutation,
  useSubFeedbackMutation,
} from '../../src/api/api';

const greenName = (g, lang) => (lang !== 'en' && g?.names?.[lang]) || g?.name || '';

const STATUS = {
  Active: { key: 'subStatusActive', bg: 'rgba(205,245,106,0.16)', fg: colors.sprout },
  Paused: { key: 'subStatusPaused', bg: 'rgba(247,224,142,0.18)', fg: '#E9D27A' },
  Cancelled: { key: 'subStatusCancelled', bg: 'rgba(243,245,239,0.1)', fg: DARK.muted },
  Ended: { key: 'subStatusEnded', bg: 'rgba(243,245,239,0.1)', fg: DARK.muted },
};
// Stored stages that have a translated word; the rest (Harvested, On its way, Skipped, Moved) fall
// back to the server's stageLabel. A Sown box reads "Growing" (M12).
const BOX_STAGE = {
  Scheduled: 'subBoxScheduled',
  Sown: 'subBoxGrowing',
  Refunded: 'subBoxRefunded',
  Delivered: 'subBoxDelivered',
};

/** @param {{ icon: any, label: string, onPress: () => void, danger?: boolean }} props */
function Action({ icon, label, onPress, danger = false }) {
  return (
    <Pressy onPress={onPress} haptics="select">
      <Glass radius={radius.md} elevated={false} innerStyle={styles.actionRow}>
        {icon}
        <Text variant="bodyMedium" style={{ flex: 1, color: danger ? colors.tomato : colors.ink }}>
          {label}
        </Text>
      </Glass>
    </Pressy>
  );
}

export default function MySubscription() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const focused = useScreenFocused();
  const lang = useSelector(selectLanguage);
  const { data, isLoading } = useMySubscriptionsQuery();
  const subs = data?.subscriptions || [];
  const sub = subs.find((s) => s.status === 'Active' || s.status === 'Paused') || subs[0] || null;

  const plan = useSubPlanQuery(sub?.planId, { skip: !sub?.planId });
  const sizes = plan.data?.plan?.sizes || [];
  const { data: plansData } = useSubPlansQuery();
  // The pass wears the pack's premium tier colour (price rank among all packs) — so the ticket a
  // customer holds is the same colour as the pack they chose.
  const tier = packTier({ id: sub?.planId }, plansData?.plans || []);
  const [update, { isLoading: updating }] = useUpdateSubscriptionMutation();
  const [cancelSub, { isLoading: cancelling }] = useCancelSubscriptionMutation();
  const [sendFeedback, { isLoading: rating }] = useSubFeedbackMutation();

  const manageSheet = useRef(null);
  const skipSheet = useRef(null);
  const sizeSheet = useRef(null);
  const cancelSheet = useRef(null);

  const act = async (body, okTitle) => {
    if (!sub) return;
    try {
      await update({ id: sub.id, ...body }).unwrap();
      haptic.success();
      dispatch(showToast({ title: okTitle, tone: 'success' }));
    } catch (e) {
      haptic.error();
      dispatch(showToast({ title: e?.message || t('subActionFailed', lang), tone: 'error' }));
    }
  };

  const doCancel = async () => {
    if (!sub) return;
    try {
      const r = await cancelSub(sub.id).unwrap();
      cancelSheet.current?.dismiss();
      haptic.success();
      dispatch(
        showToast({
          title: t('subCancelledToast', lang),
          message:
            Number(r.refundPaise) > 0
              ? t('subRefundToWallet', lang, { amount: Math.round(Number(r.refundPaise) / 100) })
              : undefined,
          tone: 'success',
        }),
      );
    } catch (e) {
      haptic.error();
      dispatch(showToast({ title: e?.message || t('subActionFailed', lang), tone: 'error' }));
    }
  };

  // M14: the two-tap first-box check, calling POST /subscriptions/:id/feedback.
  const rate = async (ratingVal) => {
    if (!sub || rating) return;
    try {
      await sendFeedback({ id: sub.id, rating: ratingVal }).unwrap();
      haptic.success();
      dispatch(showToast({ title: t('subRateThanks', lang), tone: 'success' }));
    } catch (e) {
      haptic.error();
      dispatch(showToast({ title: e?.message || t('subActionFailed', lang), tone: 'error' }));
    }
  };

  const scheduled = (sub?.boxes || []).filter((b) => b.stage === 'Scheduled');

  if (isLoading) {
    return (
      <View style={styles.root}>
        <StatusBar style={focused ? 'light' : 'dark'} />
        <Ambient variant="noir" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
          <Header lang={lang} onBack={() => router.back()} />
          <Skeleton height={150} radius={radius.lg} style={{ marginTop: 8 }} />
          <Skeleton height={120} radius={radius.lg} style={{ marginTop: 16 }} />
        </View>
      </View>
    );
  }

  if (!sub) {
    return (
      <View style={styles.root}>
        <StatusBar style={focused ? 'light' : 'dark'} />
        <Ambient variant="noir" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20, flex: 1 }}>
          <Header lang={lang} onBack={() => router.back()} />
          <EmptyState
            title={t('subNoneYet', lang)}
            message={t('subNoneYetSub', lang)}
            action={{
              title: t('subBrowsePacks', lang),
              onPress: () => router.replace('/subscription'),
            }}
            style={{ flex: 1, justifyContent: 'center' }}
          />
        </View>
      </View>
    );
  }

  const status = STATUS[sub.status] || STATUS.Ended;
  const live = sub.status === 'Active' || sub.status === 'Paused';
  // An active pass shows its tier colour on the status pill; paused/cancelled keep their own cue.
  const statusBg = sub.status === 'Active' ? tier.chip : status.bg;
  const statusFg = sub.status === 'Active' ? tier.accent : status.fg;
  // M14: once their first box has arrived and they haven't rated, ask how it was (two taps).
  const showFeedback = !sub.feedback && (sub.boxes || []).some((b) => b.stage === 'Delivered');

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
        <Header lang={lang} onBack={() => router.back()} />

        <Animated.View
          entering={FadeInDown.duration(360).springify().damping(18)}
          style={styles.statusWrap}
        >
          <NeonGlow width={360} height={220} color={tier.accent} style={styles.statusGlow} />
          <Glass
            tone="dark"
            radius={radius.lg}
            style={styles.statusGlowCard}
            innerStyle={{ padding: 18, overflow: 'hidden' }}
          >
            <LinearGradient
              colors={tier.grad}
              start={{ x: 0, y: 0 }}
              end={{ x: 0.6, y: 1 }}
              style={styles.statusSheen}
              pointerEvents="none"
            />
            {/* Pass stub — the plan reads as a weekly microgreens pass, in the pack's tier colour. */}
            <View style={styles.passKicker}>
              <Mono style={[styles.passSerial, { color: tier.accent }]}>
                {t('subPassLabel', lang)}
              </Mono>
              <Ticket size={16} color={tier.accent} />
            </View>
            <View style={styles.topRow}>
              <View style={{ flex: 1 }}>
                <Text variant="h3" color={DARK.text}>
                  {sub.planName}
                </Text>
                <Small style={{ marginTop: 2, color: DARK.muted }}>
                  {sizes.find((s) => s.key === sub.sizeKey)?.label || sub.sizeKey} ·{' '}
                  <Money paise={sub.pricePaise} variant="small" color={DARK.muted} />
                  {t('subPerMonth', lang)}
                </Small>
              </View>
              <View style={[styles.pill, { backgroundColor: statusBg }]}>
                <Small style={{ color: statusFg }}>{t(status.key, lang)}</Small>
              </View>
            </View>

            {/* perforation — the tear line of the pass */}
            <View style={styles.perf}>
              <View style={[styles.notch, styles.notchLeft]} />
              {Array.from({ length: 26 }).map((_, i) => (
                <View key={i} style={styles.perfDash} />
              ))}
              <View style={[styles.notch, styles.notchRight]} />
            </View>

            {live ? (
              <View style={[styles.grownChip, { borderColor: tier.edge }]}>
                <Sprout size={14} color={tier.accent} strokeWidth={2.4} />
                <Small style={[styles.grownChipTxt, { color: tier.accent }]}>
                  {t('subGrownToOrder', lang)}
                </Small>
              </View>
            ) : null}

            {sub.status === 'Paused' ? (
              <Small style={{ marginTop: 12, color: DARK.muted }}>{t('subPausedNote', lang)}</Small>
            ) : sub.nextDeliveryDate ? (
              <View style={styles.nextRow}>
                <CalendarClock size={16} color={tier.accent} />
                <Small style={{ color: DARK.muted }}>
                  {t('subNextBox', lang, { date: formatDateShort(sub.nextDeliveryDate) })}
                </Small>
                <View style={{ flex: 1 }} />
                <Small style={{ color: DARK.muted }}>
                  {t(sub.boxesLeft === 1 ? 'subBoxesLeftOne' : 'subBoxesLeftMany', lang, {
                    n: sub.boxesLeft,
                  })}
                </Small>
              </View>
            ) : null}

            {sub.renewable ? (
              <View style={{ marginTop: 14 }}>
                <Small style={{ marginBottom: 8, color: DARK.muted }}>
                  {sub.renewByDate
                    ? t('subRenewNote', lang, { date: formatDateShort(sub.renewByDate) })
                    : t('subRenewDue', lang)}
                </Small>
                <Button
                  title={t('subRenewCta', lang)}
                  variant="accent"
                  size="md"
                  accentColor={tier.accent}
                  accentInk={tier.ink}
                  onPress={() =>
                    router.push({
                      pathname: '/subscription/checkout',
                      params: { planId: sub.planId, sizeKey: sub.sizeKey, renewId: sub.id },
                    })
                  }
                />
              </View>
            ) : null}

            {live ? (
              <Button
                title={t('subManage', lang)}
                variant="glass"
                size="md"
                style={{ marginTop: 16 }}
                onPress={() => manageSheet.current?.present()}
              />
            ) : (
              <Button
                title={t('subBrowsePacks', lang)}
                variant="primary"
                size="md"
                style={{ marginTop: 16 }}
                onPress={() => router.replace('/subscription')}
              />
            )}
          </Glass>
        </Animated.View>

        {/* First-box check (M14) */}
        {showFeedback ? (
          <Animated.View
            entering={FadeInDown.delay(40).duration(360).springify().damping(18)}
            style={{ marginTop: 16 }}
          >
            <Glass tone="dark" radius={radius.lg} innerStyle={{ padding: 18 }}>
              <Text variant="h3" color={DARK.text}>
                {t('subRateTitle', lang)}
              </Text>
              <Small style={{ marginTop: 4, color: DARK.muted }}>{t('subRateBody', lang)}</Small>
              <View style={styles.rateRow}>
                <Pressy
                  onPress={() => rate('loved')}
                  haptics="select"
                  style={{ flex: 1 }}
                  accessibilityLabel={t('subRateLoved', lang)}
                >
                  <Glass
                    tone="dark"
                    radius={radius.md}
                    elevated={false}
                    innerStyle={styles.rateBtn}
                  >
                    <Check size={16} color={colors.sprout} />
                    <Text variant="bodyMedium" style={{ color: colors.sprout }}>
                      {t('subRateLoved', lang)}
                    </Text>
                  </Glass>
                </Pressy>
                <Pressy
                  onPress={() => rate('not_great')}
                  haptics="select"
                  style={{ flex: 1 }}
                  accessibilityLabel={t('subRateNotGreat', lang)}
                >
                  <Glass
                    tone="dark"
                    radius={radius.md}
                    elevated={false}
                    innerStyle={styles.rateBtn}
                  >
                    <Text variant="bodyMedium" color={DARK.text}>
                      {t('subRateNotGreat', lang)}
                    </Text>
                  </Glass>
                </Pressy>
              </View>
            </Glass>
          </Animated.View>
        ) : null}

        {/* This week's greens */}
        {sub.thisWeeksGreens && sub.thisWeeksGreens.length ? (
          <Animated.View
            entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
            style={{ marginTop: 20 }}
          >
            <Label color={DARK.muted} style={{ marginBottom: 8 }}>
              {t('subThisWeeksGreens', lang)}
            </Label>
            <View style={styles.chips}>
              {sub.thisWeeksGreens.map((g) => (
                <View key={g.key} style={[styles.chip, { borderWidth: 1, borderColor: tier.edge }]}>
                  <Small style={{ color: tier.accent }}>{greenName(g, lang)}</Small>
                </View>
              ))}
            </View>
          </Animated.View>
        ) : null}

        {/* Nutrition + how-it-works links (M7) */}
        <Animated.View
          entering={FadeInDown.delay(80).duration(360).springify().damping(18)}
          style={{ marginTop: 20 }}
        >
          <Glass tone="dark" radius={radius.lg} innerStyle={{ padding: 4 }}>
            <Pressy
              onPress={() => router.push(`/subscription/nutrition?planId=${sub.planId}`)}
              haptics="select"
              style={styles.linkRow}
            >
              <Info size={16} color={tier.accent} />
              <Text variant="small" color={DARK.text} style={{ flex: 1 }}>
                {t('subNutritionLink', lang)}
              </Text>
              <ChevronRight size={18} color={DARK.faint} />
            </Pressy>
            <View style={styles.linkDivider} />
            <Pressy
              onPress={() => router.push('/subscription/how-it-works')}
              haptics="select"
              style={styles.linkRow}
            >
              <CalendarClock size={16} color={tier.accent} />
              <Text variant="small" color={DARK.text} style={{ flex: 1 }}>
                {t('subHowLink', lang)}
              </Text>
              <ChevronRight size={18} color={DARK.faint} />
            </Pressy>
          </Glass>
        </Animated.View>

        {/* Schedule */}
        <Animated.View
          entering={FadeInDown.delay(100).duration(360).springify().damping(18)}
          style={{ marginTop: 20 }}
        >
          <Label color={DARK.muted} style={{ marginBottom: 8 }}>
            {t('subSchedule', lang)}
          </Label>
          <Glass tone="dark" radius={radius.lg} innerStyle={{ padding: 8 }}>
            {(sub.boxes || []).map((b, i) => (
              <View key={b.boxNumber} style={[styles.boxRow, i > 0 && styles.boxDivider]}>
                <View style={styles.boxNum}>
                  <Small style={{ color: tier.accent }}>{b.boxNumber}</Small>
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="small" color={DARK.text}>
                    {t('subBoxN', lang, { n: b.boxNumber })}
                  </Text>
                  <Small style={{ color: DARK.muted }}>{formatDateShort(b.deliveryDate)}</Small>
                </View>
                <Small style={{ color: DARK.muted }}>
                  {BOX_STAGE[b.stage] ? t(BOX_STAGE[b.stage], lang) : b.stageLabel || b.stage}
                </Small>
              </View>
            ))}
          </Glass>
        </Animated.View>
      </ScrollView>

      {/* Manage actions */}
      <Sheet ref={manageSheet} title={t('subManage', lang)}>
        <View style={{ gap: 10 }}>
          {sub.status === 'Active' ? (
            <Action
              icon={<SkipForward size={18} color={colors.ink} />}
              label={t('subSkipWeek', lang)}
              onPress={() => {
                manageSheet.current?.dismiss();
                setTimeout(() => skipSheet.current?.present(), 250);
              }}
            />
          ) : null}
          {sub.status === 'Active' ? (
            <Action
              icon={<PauseCircle size={18} color={colors.ink} />}
              label={t('subPauseAction', lang)}
              onPress={() => {
                manageSheet.current?.dismiss();
                act({ action: 'pause' }, t('subPausedToast', lang));
              }}
            />
          ) : null}
          {sub.status === 'Paused' ? (
            <Action
              icon={<PlayCircle size={18} color={colors.ink} />}
              label={t('subResumeAction', lang)}
              onPress={() => {
                manageSheet.current?.dismiss();
                act({ action: 'resume' }, t('subResumedToast', lang));
              }}
            />
          ) : null}
          {sub.status === 'Active' && sizes.length ? (
            <Action
              icon={<Settings2 size={18} color={colors.ink} />}
              label={t('subChangeSizeAction', lang)}
              onPress={() => {
                manageSheet.current?.dismiss();
                setTimeout(() => sizeSheet.current?.present(), 250);
              }}
            />
          ) : null}
          <Action
            icon={<Trash2 size={18} color={colors.tomato} />}
            label={t('subCancelAction', lang)}
            danger
            onPress={() => {
              manageSheet.current?.dismiss();
              setTimeout(() => cancelSheet.current?.present(), 250);
            }}
          />
        </View>
      </Sheet>

      {/* Skip a box */}
      <Sheet ref={skipSheet} title={t('subSkipWeek', lang)} subtitle={t('subPickBoxToSkip', lang)}>
        <View style={{ gap: 10 }}>
          {scheduled.map((b) => (
            <Pressy
              key={b.boxNumber}
              haptics="select"
              disabled={updating}
              onPress={() => {
                skipSheet.current?.dismiss();
                act({ action: 'skip', boxNumber: b.boxNumber }, t('subSkippedToast', lang));
              }}
            >
              <Glass radius={radius.md} elevated={false} innerStyle={styles.actionRow}>
                <View style={styles.boxNum}>
                  <Small style={{ color: colors.leafDeep }}>{b.boxNumber}</Small>
                </View>
                <Text variant="bodyMedium" style={{ flex: 1 }}>
                  {t('subBoxN', lang, { n: b.boxNumber })} · {formatDateShort(b.deliveryDate)}
                </Text>
              </Glass>
            </Pressy>
          ))}
        </View>
      </Sheet>

      {/* Change size */}
      <Sheet
        ref={sizeSheet}
        title={t('subChangeSizeTitle', lang)}
        subtitle={t('subChangeSizeBody', lang)}
      >
        <View style={{ gap: 10 }}>
          {sizes.map((s) => {
            const active = s.key === sub.sizeKey;
            const diff = Number(s.pricePaise) - Number(sub.pricePaise);
            return (
              <Pressy
                key={s.key}
                haptics="select"
                disabled={updating || active}
                onPress={() => {
                  sizeSheet.current?.dismiss();
                  act({ action: 'changeSize', sizeKey: s.key }, t('subSizeChangedToast', lang));
                }}
              >
                <Glass
                  radius={radius.md}
                  elevated={false}
                  innerStyle={[
                    styles.actionRow,
                    active && { borderWidth: 1.5, borderColor: colors.leaf },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium">{s.label}</Text>
                    <Small muted>{t('subServingsWeek', lang, { n: s.servingsPerWeek })}</Small>
                  </View>
                  {active ? (
                    <Check size={18} color={colors.leafDeep} />
                  ) : diff !== 0 ? (
                    <Small muted>
                      {diff > 0
                        ? t('subSizeUpBy', lang, { amount: Math.round(diff / 100) })
                        : t('subSizeDownBy', lang, { amount: Math.round(-diff / 100) })}
                    </Small>
                  ) : null}
                </Glass>
              </Pressy>
            );
          })}
        </View>
      </Sheet>

      {/* Cancel confirm */}
      <Sheet ref={cancelSheet} title={t('subCancelTitle', lang)}>
        <Small muted style={{ lineHeight: 20 }}>
          {t('subCancelBody', lang)}
        </Small>
        <View style={{ gap: 10, marginTop: 20 }}>
          <Button
            title={t('subCancelConfirm', lang)}
            variant="danger"
            size="md"
            loading={cancelling}
            onPress={doCancel}
          />
          <Button
            title={t('subCancelKeep', lang)}
            variant="glass"
            size="md"
            onPress={() => cancelSheet.current?.dismiss()}
          />
        </View>
      </Sheet>
    </View>
  );
}

/** @param {{ lang: string, onBack: () => void }} props */
function Header({ lang, onBack }) {
  return (
    <View style={styles.header}>
      <Pressy onPress={onBack} haptics="select" accessibilityLabel={t('back', lang)}>
        <Glass tone="dark" radius={radius.pill} innerStyle={styles.iconBtn}>
          <ArrowLeft size={20} color={DARK.text} />
        </Glass>
      </Pressy>
      <Display color={DARK.text}>{t('subMineTitle', lang)}</Display>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: DARK.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  statusWrap: { position: 'relative' },
  statusGlow: { position: 'absolute', top: -46, alignSelf: 'center' },
  statusGlowCard: { ...shadow.glow },
  statusSheen: { position: 'absolute', top: 0, left: 0, right: 0, height: '70%' },
  passKicker: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  passSerial: { fontSize: 11, letterSpacing: 2, textTransform: 'uppercase', color: colors.sprout },
  perf: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 2,
    marginVertical: 16,
    // let the notch circles poke to the card edge, where the card's overflow:hidden bites them in
    marginHorizontal: -2,
  },
  perfDash: { width: 6, height: 2, borderRadius: 1, backgroundColor: DARK.hair },
  notch: {
    position: 'absolute',
    top: -11,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: DARK.bg,
  },
  notchLeft: { left: -30 },
  notchRight: { right: -30 },
  topRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  pill: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999 },
  grownChip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: 14,
    borderWidth: 1,
    borderColor: NEON.edge,
    backgroundColor: DARK.chip,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  grownChipTxt: { color: colors.sprout, fontWeight: '600' },
  nextRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: DARK.chip,
  },
  boxRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 },
  boxDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: DARK.hair },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 14 },
  linkDivider: { height: StyleSheet.hairlineWidth, backgroundColor: DARK.hair, marginHorizontal: 12 },
  boxNum: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: DARK.chip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  rateRow: { flexDirection: 'row', gap: 12, marginTop: 16 },
  rateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
  },
});
