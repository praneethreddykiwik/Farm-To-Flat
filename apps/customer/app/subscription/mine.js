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
  PauseCircle,
  PlayCircle,
  Settings2,
  SkipForward,
  Sprout,
  Ticket,
  Trash2,
} from 'lucide-react-native';
import {
  Button,
  Display,
  EmptyState,
  Glass,
  Label,
  Money,
  Mono,
  Pressy,
  ProductImage,
  Sheet,
  Skeleton,
  Small,
  Text,
} from '../../src/ui';
import { StatusBar } from 'expo-status-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { colors, radius, shadow } from '../../src/theme';
import { planLight, CHIP_COLORS, greenChipTone } from '../../src/features/microgreens/light';
import { MicrogreenArt } from '../../src/features/microgreens/MicrogreenArt';
import { MicrogreensMark } from '../../src/features/microgreens/MicrogreensLogo';
import { PackImageCarousel, packImages } from '../../src/features/microgreens/PackImageCarousel';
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

// Light-mode status styling. The `key` (translation) and the status→entry lookup are unchanged;
// only the pill colours moved to light values. Active borrows the pack's own light chip/ink below.
const STATUS = {
  Active: { key: 'subStatusActive', bg: 'rgba(0,0,0,0.05)', fg: '#5A655C' },
  Paused: { key: 'subStatusPaused', bg: 'rgba(242,193,78,0.20)', fg: '#8A6A1E' },
  Cancelled: { key: 'subStatusCancelled', bg: 'rgba(0,0,0,0.05)', fg: '#5A655C' },
  Ended: { key: 'subStatusEnded', bg: 'rgba(0,0,0,0.05)', fg: '#5A655C' },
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
  const lang = useSelector(selectLanguage);
  const { data, isLoading } = useMySubscriptionsQuery();
  const subs = data?.subscriptions || [];
  const sub = subs.find((s) => s.status === 'Active' || s.status === 'Paused') || subs[0] || null;

  const plan = useSubPlanQuery(sub?.planId, { skip: !sub?.planId });
  const sizes = plan.data?.plan?.sizes || [];
  const passImages = packImages(plan.data?.plan);
  useSubPlansQuery(); // kept warm so the plans cache is primed for the manage sheets
  // The pass wears the pack's own light colour, keyed by pack id — so the ticket a customer holds is
  // the same colour as the pack they chose. Falls back to the entry pack when the id is unknown.
  const L = planLight(sub?.planId);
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
      <View style={[styles.root, { backgroundColor: L.bg }]}>
        <StatusBar style="dark" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20 }}>
          <Header lang={lang} tint={L} onBack={() => router.back()} />
          <Skeleton height={150} radius={radius.lg} style={{ marginTop: 8 }} />
          <Skeleton height={120} radius={radius.lg} style={{ marginTop: 16 }} />
        </View>
      </View>
    );
  }

  if (!sub) {
    return (
      <View style={[styles.root, { backgroundColor: L.bg }]}>
        <StatusBar style="dark" />
        <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20, flex: 1 }}>
          <Header lang={lang} tint={L} onBack={() => router.back()} />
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
  // An active pass shows its pack colour on the status pill; paused/cancelled keep their own cue.
  const statusBg = sub.status === 'Active' ? L.chip : status.bg;
  const statusFg = sub.status === 'Active' ? L.ink : status.fg;
  // M14: once their first box has arrived and they haven't rated, ask how it was (two taps).
  const showFeedback = !sub.feedback && (sub.boxes || []).some((b) => b.stage === 'Delivered');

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
        <Header lang={lang} tint={L} onBack={() => router.back()} />

        <Animated.View
          entering={FadeInDown.duration(360).springify().damping(18)}
          style={styles.statusWrap}
        >
          <View
            style={[
              styles.card,
              { backgroundColor: L.surface, borderColor: L.border },
              shadow.soft,
            ]}
          >
            {/* a faint wash of the pack colour across the top of the pass */}
            <LinearGradient
              colors={[L.chip, L.surface]}
              start={{ x: 0, y: 0 }}
              end={{ x: 0.6, y: 1 }}
              style={styles.statusSheen}
              pointerEvents="none"
            />
            {passImages.length ? (
              <View style={[styles.passPhoto, { borderColor: L.border }]}>
                <PackImageCarousel
                  images={passImages}
                  name={sub.planName}
                  renderWidth={720}
                  dots={passImages.length > 1}
                />
              </View>
            ) : null}
            {/* Pass stub — the plan reads as a weekly microgreens pass, in the pack's colour. */}
            <View style={styles.passKicker}>
              <Mono style={[styles.passSerial, { color: L.ink2 }]}>{t('subPassLabel', lang)}</Mono>
              <Ticket size={16} color={L.accent} />
            </View>
            <View style={styles.topRow}>
              <View style={{ flex: 1 }}>
                <Text variant="h3" color={L.ink}>
                  {sub.planName}
                </Text>
                <Small style={{ marginTop: 2, color: L.ink2 }}>
                  {sizes.find((s) => s.key === sub.sizeKey)?.label || sub.sizeKey} ·{' '}
                  <Money paise={sub.pricePaise} variant="small" color={L.ink2} />
                  {t('subPerMonth', lang)}
                </Small>
              </View>
              <View style={[styles.pill, { backgroundColor: statusBg }]}>
                <Small style={{ color: statusFg }}>{t(status.key, lang)}</Small>
              </View>
            </View>

            {/* perforation — the tear line of the pass */}
            <View style={styles.perf}>
              <View style={[styles.notch, styles.notchLeft, { backgroundColor: L.bg }]} />
              {Array.from({ length: 26 }).map((_, i) => (
                <View key={i} style={styles.perfDash} />
              ))}
              <View style={[styles.notch, styles.notchRight, { backgroundColor: L.bg }]} />
            </View>

            {live ? (
              <View
                style={[styles.grownChip, { backgroundColor: L.chip, borderColor: L.border }]}
              >
                <Sprout size={14} color={L.accent} strokeWidth={2.4} />
                <Small style={[styles.grownChipTxt, { color: L.ink }]}>
                  {t('subGrownToOrder', lang)}
                </Small>
              </View>
            ) : null}

            {sub.status === 'Paused' ? (
              <Small style={{ marginTop: 12, color: L.ink2 }}>{t('subPausedNote', lang)}</Small>
            ) : sub.nextDeliveryDate ? (
              <View style={styles.nextRow}>
                <CalendarClock size={16} color={L.accent} />
                <Small style={{ color: L.ink2 }}>
                  {t('subNextBox', lang, { date: formatDateShort(sub.nextDeliveryDate) })}
                </Small>
                <View style={{ flex: 1 }} />
                <Small style={{ color: L.ink2 }}>
                  {t(sub.boxesLeft === 1 ? 'subBoxesLeftOne' : 'subBoxesLeftMany', lang, {
                    n: sub.boxesLeft,
                  })}
                </Small>
              </View>
            ) : null}

            {sub.renewable ? (
              <View style={{ marginTop: 14 }}>
                <Small style={{ marginBottom: 8, color: L.ink2 }}>
                  {sub.renewByDate
                    ? t('subRenewNote', lang, { date: formatDateShort(sub.renewByDate) })
                    : t('subRenewDue', lang)}
                </Small>
                <Button
                  title={t('subRenewCta', lang)}
                  variant="accent"
                  size="md"
                  accentColor={L.accent}
                  accentInk={L.ctaInk}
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
          </View>
        </Animated.View>

        {/* First-box check (M14) */}
        {showFeedback ? (
          <Animated.View
            entering={FadeInDown.delay(40).duration(360).springify().damping(18)}
            style={{ marginTop: 16 }}
          >
            <View
              style={[styles.card, { backgroundColor: L.surface, borderColor: L.border }, shadow.soft]}
            >
              <Text variant="h3" color={L.ink}>
                {t('subRateTitle', lang)}
              </Text>
              <Small style={{ marginTop: 4, color: L.ink2 }}>{t('subRateBody', lang)}</Small>
              <View style={styles.rateRow}>
                <Pressy
                  onPress={() => rate('loved')}
                  haptics="select"
                  style={{ flex: 1 }}
                  accessibilityLabel={t('subRateLoved', lang)}
                >
                  <View style={[styles.rateBtn, { backgroundColor: L.chip, borderColor: L.border }]}>
                    <Check size={16} color={L.accent} />
                    <Text variant="bodyMedium" style={{ color: L.ink }}>
                      {t('subRateLoved', lang)}
                    </Text>
                  </View>
                </Pressy>
                <Pressy
                  onPress={() => rate('not_great')}
                  haptics="select"
                  style={{ flex: 1 }}
                  accessibilityLabel={t('subRateNotGreat', lang)}
                >
                  <View
                    style={[styles.rateBtn, { backgroundColor: L.surface, borderColor: L.border }]}
                  >
                    <Text variant="bodyMedium" color={L.ink2}>
                      {t('subRateNotGreat', lang)}
                    </Text>
                  </View>
                </Pressy>
              </View>
            </View>
          </Animated.View>
        ) : null}

        {/* This week's greens */}
        {sub.thisWeeksGreens && sub.thisWeeksGreens.length ? (
          <Animated.View
            entering={FadeInDown.delay(60).duration(360).springify().damping(18)}
            style={{ marginTop: 20 }}
          >
            <Label color={L.ink2} style={{ marginBottom: 8 }}>
              {t('subThisWeeksGreens', lang)}
            </Label>
            <View style={styles.chips}>
              {sub.thisWeeksGreens.map((g) => (
                <View
                  key={g.key}
                  style={[styles.chip, { backgroundColor: L.chip, borderColor: L.border }]}
                >
                  <View
                    style={[
                      styles.chipThumb,
                      { backgroundColor: (CHIP_COLORS[greenChipTone(g.key)] || {}).bg || L.surface },
                    ]}
                  >
                    {g.image ? (
                      <ProductImage
                        uri={g.image}
                        name={greenName(g, lang)}
                        size="fill"
                        radius={0}
                        renderWidth={90}
                        transition={0}
                      />
                    ) : (
                      <MicrogreenArt kind="green" item={g} size="fill" radius={0} onLight />
                    )}
                  </View>
                  <Small style={{ color: L.ink }}>{greenName(g, lang)}</Small>
                </View>
              ))}
            </View>
          </Animated.View>
        ) : null}

        {/* Schedule */}
        <Animated.View
          entering={FadeInDown.delay(100).duration(360).springify().damping(18)}
          style={{ marginTop: 20 }}
        >
          <Label color={L.ink2} style={{ marginBottom: 8 }}>
            {t('subSchedule', lang)}
          </Label>
          <View
            style={[
              styles.card,
              { backgroundColor: L.surface, borderColor: L.border, padding: 8 },
              shadow.soft,
            ]}
          >
            {(sub.boxes || []).map((b, i) => (
              <View key={b.boxNumber} style={[styles.boxRow, i > 0 && styles.boxDivider]}>
                <View style={[styles.boxNum, { backgroundColor: L.chip }]}>
                  <Small style={{ color: L.ink }}>{b.boxNumber}</Small>
                </View>
                <View style={{ flex: 1 }}>
                  <Text variant="small" color={L.ink}>
                    {t('subBoxN', lang, { n: b.boxNumber })}
                  </Text>
                  <Small style={{ color: L.ink2 }}>{formatDateShort(b.deliveryDate)}</Small>
                </View>
                <Small style={{ color: L.ink2 }}>
                  {BOX_STAGE[b.stage] ? t(BOX_STAGE[b.stage], lang) : b.stageLabel || b.stage}
                </Small>
              </View>
            ))}
          </View>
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
                <View style={[styles.boxNum, { backgroundColor: L.chip }]}>
                  <Small style={{ color: L.ink }}>{b.boxNumber}</Small>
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
                    active && { borderWidth: 1.5, borderColor: L.accent },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text variant="bodyMedium">{s.label}</Text>
                    <Small muted>{t('subServingsWeek', lang, { n: s.servingsPerWeek })}</Small>
                  </View>
                  {active ? (
                    <Check size={18} color={L.accent} />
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

/** @param {{ lang: string, tint: any, onBack: () => void }} props */
function Header({ lang, tint, onBack }) {
  return (
    <View style={styles.header}>
      <Pressy onPress={onBack} haptics="select" accessibilityLabel={t('back', lang)}>
        <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
          <ArrowLeft size={20} color={tint.ink} />
        </Glass>
      </Pressy>
      <Display color={tint.ink}>{t('subMineTitle', lang)}</Display>
      <View style={{ flex: 1 }} />
      <MicrogreensMark size={22} tone="inkOnLight" title={t('subMineTitle', lang)} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 16 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  statusWrap: { position: 'relative' },
  card: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth * 2,
    overflow: 'hidden',
    padding: 18,
  },
  statusSheen: { position: 'absolute', top: 0, left: 0, right: 0, height: '60%' },
  passPhoto: {
    height: 140,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    marginBottom: 14,
  },
  passKicker: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  passSerial: { fontSize: 11, letterSpacing: 2, textTransform: 'uppercase' },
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
  perfDash: { width: 6, height: 2, borderRadius: 1, backgroundColor: 'rgba(0,0,0,0.12)' },
  notch: {
    position: 'absolute',
    top: -11,
    width: 24,
    height: 24,
    borderRadius: 12,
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
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  grownChipTxt: { fontWeight: '600' },
  nextRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 6,
    paddingRight: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  chipThumb: {
    width: 30,
    height: 30,
    borderRadius: 15,
    overflow: 'hidden',
  },
  boxRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 10 },
  boxDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(0,0,0,0.08)' },
  boxNum: {
    width: 30,
    height: 30,
    borderRadius: 10,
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
    borderRadius: radius.md,
    borderWidth: 1,
  },
});
