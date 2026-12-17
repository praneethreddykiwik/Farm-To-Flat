import React, { useMemo, useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import { ArrowLeft, CalendarX, Pause, Play, Repeat, Trash2 } from 'lucide-react-native';
import { Ambient, Button, Display, Glass, Label, Pressy, Small, Text } from '../src/ui';
import {
  useGetCartQuery,
  useGetStandingOrderQuery,
  usePauseStandingOrderMutation,
  useRemoveStandingOrderMutation,
  useResumeStandingOrderMutation,
  useSaveStandingOrderMutation,
} from '../src/api/api';
import { selectLanguage, showToast } from '../src/features/ui/uiSlice';
import { t } from '../src/lib/i18n';
import { formatPaise } from '../src/lib/money';
import { formatDateShort, addDaysISO, todayISO } from '../src/lib/dates';
import { haptic } from '../src/lib/haptics';
import { colors, radius } from '../src/theme';

// Chips shown Monday → Sunday; values are JS weekdays (0 = Sun … 6 = Sat) to match the server.
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** "Mon, Tue, Fri" or "Every day" for a set of weekday numbers. */
function daysLabel(days, lang) {
  if (!days || days.length === 0) return '';
  if (days.length === 7) return t('soEveryDay', lang);
  return DAY_ORDER.filter((d) => days.includes(d))
    .map((d) => t(`soDay${d}`, lang))
    .join(', ');
}

/**
 * Standing order — the recurring weekly basket. Set the basket (from what is in the cart now),
 * choose the days, and save. An existing order can be paused, skipped for tomorrow, or removed.
 * Nothing is ever ordered or charged here: the home card fills the basket and the customer confirms.
 */
export default function StandingOrder() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const lang = useSelector(selectLanguage);

  const { data, isLoading } = useGetStandingOrderQuery();
  const cart = useGetCartQuery();
  const [save, { isLoading: saving }] = useSaveStandingOrderMutation();
  const [pause, { isLoading: pausing }] = usePauseStandingOrderMutation();
  const [resume, { isLoading: resuming }] = useResumeStandingOrderMutation();
  const [remove, { isLoading: removing }] = useRemoveStandingOrderMutation();

  const so = data?.standingOrder || null;
  const cartItems = useMemo(() => cart.data?.cart?.items || [], [cart.data]);

  // Which basket we will save: the saved one, or the one in the cart right now.
  const [source, setSource] = useState(/** @type {'saved'|'cart'} */ ('saved'));
  // The chosen weekdays — seeded from the saved order, or every day for a first-time set-up.
  const [days, setDays] = useState(/** @type {number[]|null} */ (null));
  const chosen = days ?? so?.days ?? ALL_DAYS;

  const useSaved = source === 'saved' && !!so;
  const shownItems = useSaved ? data?.preview?.items || [] : cartItems;
  const shownTotal = useSaved
    ? Number(data?.preview?.totalPaise || 0)
    : Number(cart.data?.cart?.totalPaise || 0);
  const hasItems = shownItems.length > 0;

  const toggleDay = (d) => {
    haptic.select();
    const next = chosen.includes(d) ? chosen.filter((x) => x !== d) : [...chosen, d];
    setDays(next);
  };
  const setEveryDay = () => {
    haptic.select();
    setDays(chosen.length === 7 ? [] : ALL_DAYS);
  };

  const onSave = async () => {
    if (!hasItems) {
      dispatch(showToast({ title: t('soNeedItems', lang), tone: 'neutral' }));
      return;
    }
    if (chosen.length === 0) {
      dispatch(showToast({ title: t('soNeedDays', lang), tone: 'neutral' }));
      return;
    }
    const items = shownItems.map((i) => ({ productId: i.productId, quantity: String(i.quantity) }));
    try {
      await save({ items, days: chosen }).unwrap();
      haptic.success();
      dispatch(showToast({ title: t('soSaved', lang), tone: 'success' }));
      setSource('saved');
      setDays(null);
    } catch (e) {
      dispatch(showToast({ title: e?.data?.message || t('soFillFailed', lang), tone: 'error' }));
    }
  };

  const onPause = async () => {
    try {
      await pause({}).unwrap();
      haptic.soft();
      dispatch(showToast({ title: t('soPaused', lang) }));
    } catch (e) {
      dispatch(showToast({ title: e?.data?.message || t('soFillFailed', lang), tone: 'error' }));
    }
  };
  const onResume = async () => {
    try {
      await resume().unwrap();
      haptic.soft();
      dispatch(showToast({ title: t('soResumed', lang), tone: 'success' }));
    } catch (e) {
      dispatch(showToast({ title: e?.data?.message || t('soFillFailed', lang), tone: 'error' }));
    }
  };
  const onSkipTomorrow = async () => {
    try {
      await pause({ until: addDaysISO(todayISO(), 1) }).unwrap();
      haptic.soft();
      dispatch(showToast({ title: t('soSkipped', lang) }));
    } catch (e) {
      dispatch(showToast({ title: e?.data?.message || t('soFillFailed', lang), tone: 'error' }));
    }
  };
  const onRemove = () => {
    Alert.alert(t('soRemoveTitle', lang), t('soRemoveBody', lang), [
      { text: t('soKeep', lang), style: 'cancel' },
      {
        text: t('soRemove', lang),
        style: 'destructive',
        onPress: async () => {
          try {
            await remove().unwrap();
            haptic.success();
            dispatch(showToast({ title: t('soRemoved', lang) }));
            setSource('cart');
            setDays(null);
          } catch (e) {
            dispatch(
              showToast({ title: e?.data?.message || t('soFillFailed', lang), tone: 'error' }),
            );
          }
        },
      },
    ]);
  };

  const statusLine = so
    ? !so.active
      ? t('soStatusPaused', lang)
      : so.pausedUntil
        ? t('soStatusSkipping', lang, { date: formatDateShort(so.pausedUntil) })
        : data?.appliesTomorrow
          ? t('soDueTomorrow', lang)
          : data?.nextDate
            ? t('soNextDue', lang, { date: formatDateShort(data.nextDate) })
            : t('soActiveOn', lang, { days: daysLabel(so.days, lang) })
    : null;

  const busy = saving || pausing || resuming || removing;
  const emptyNoOrder = !isLoading && !so && cartItems.length === 0;

  return (
    <View style={styles.root}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 40,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Pressy
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)'))}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
        </View>

        <Animated.View entering={FadeInDown.duration(360).springify().damping(18)}>
          <Label>{t('soTitle', lang)}</Label>
          <Display style={{ marginTop: 2 }}>{t('soManageTitle', lang)}</Display>
          <Small muted style={{ marginTop: 6 }}>
            {t('soIntro', lang)}
          </Small>
        </Animated.View>

        {/* Nothing saved and nothing in the basket: send them to the shop first. */}
        {emptyNoOrder ? (
          <Animated.View entering={FadeInDown.delay(60).duration(320)} style={{ marginTop: 20 }}>
            <Glass radius={radius.lg} innerStyle={{ padding: 20 }}>
              <Repeat size={22} color={colors.leafDeep} />
              <Text variant="bodyMedium" style={{ marginTop: 10 }}>
                {t('soEmpty', lang)}
              </Text>
              <Button
                title={t('soGoShop', lang)}
                onPress={() => router.replace('/(tabs)')}
                style={{ marginTop: 16 }}
              />
            </Glass>
          </Animated.View>
        ) : null}

        {/* Status + controls for an existing order. */}
        {so ? (
          <Animated.View entering={FadeInDown.delay(60).duration(320)} style={{ marginTop: 18 }}>
            <Glass radius={radius.lg} innerStyle={styles.status}>
              <View style={styles.statusIcon}>
                <Repeat size={18} color={colors.leafDeep} />
              </View>
              <View style={{ flex: 1 }}>
                <Text variant="smallMedium">{t('soActiveOn', lang, { days: daysLabel(so.days, lang) })}</Text>
                <Small muted>{statusLine}</Small>
              </View>
            </Glass>
            <View style={styles.controls}>
              {so.active && !so.pausedUntil ? (
                <Button
                  title={t('soSkipTomorrow', lang)}
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onPress={onSkipTomorrow}
                  icon={<CalendarX size={16} color={colors.ink} />}
                />
              ) : null}
              {so.active ? (
                <Button
                  title={t('soPause', lang)}
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onPress={onPause}
                  icon={<Pause size={16} color={colors.ink} />}
                />
              ) : (
                <Button
                  title={t('soResume', lang)}
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onPress={onResume}
                  icon={<Play size={16} color={colors.ink} />}
                />
              )}
            </View>
          </Animated.View>
        ) : null}

        {/* The basket that repeats. */}
        {!emptyNoOrder ? (
          <>
            <View style={styles.sectionHead}>
              <Label>{t('soItems', lang)}</Label>
              {so && cartItems.length > 0 ? (
                <Pressy onPress={() => setSource(source === 'cart' ? 'saved' : 'cart')} haptics="select">
                  <Small color={colors.leafDeep}>
                    {source === 'cart' ? t('soManage', lang) : t('soUseCurrent', lang)}
                  </Small>
                </Pressy>
              ) : null}
            </View>
            <Glass radius={radius.lg} blur={false} innerStyle={{ padding: 4 }}>
              {hasItems ? (
                shownItems.map((i, idx) => (
                  <View
                    key={i.productId}
                    style={[styles.item, idx < shownItems.length - 1 && styles.itemDivider]}
                  >
                    <Text variant="bodyMedium" style={{ flex: 1 }} numberOfLines={1}>
                      {i.name || i.productId}
                    </Text>
                    <Small muted>× {String(i.quantity).replace(/\.000$/, '')}</Small>
                  </View>
                ))
              ) : (
                <View style={styles.item}>
                  <Small muted>{t('soEmpty', lang)}</Small>
                </View>
              )}
            </Glass>
            {data?.preview?.missing?.length && useSaved ? (
              <Small color={colors.amber} style={{ marginTop: 6 }}>
                {t('soMissing', lang)}
              </Small>
            ) : null}
            {hasItems ? (
              <Small muted style={{ marginTop: 8 }}>
                {t('soAbout', lang, { amount: formatPaise(shownTotal) })}
              </Small>
            ) : null}

            {/* Days */}
            <Label style={{ marginTop: 22, marginBottom: 8 }}>{t('soPickDays', lang)}</Label>
            <View style={styles.chips}>
              {DAY_ORDER.map((d) => {
                const on = chosen.includes(d);
                return (
                  <Pressy key={d} onPress={() => toggleDay(d)} haptics="select">
                    <View style={[styles.chip, on && styles.chipOn]}>
                      <Text variant="smallMedium" color={on ? colors.white : colors.ink}>
                        {t(`soDay${d}`, lang)}
                      </Text>
                    </View>
                  </Pressy>
                );
              })}
            </View>
            <Pressy onPress={setEveryDay} haptics="select" style={{ marginTop: 10 }}>
              <Small color={colors.leafDeep}>{t('soEveryDay', lang)}</Small>
            </Pressy>

            <Button
              title={so ? t('soUpdate', lang) : t('soSave', lang)}
              onPress={onSave}
              loading={saving}
              disabled={busy || !hasItems}
              style={{ marginTop: 22 }}
            />
            {so ? (
              <Button
                title={t('soRemove', lang)}
                variant="ghost"
                disabled={busy}
                onPress={onRemove}
                icon={<Trash2 size={16} color={colors.tomato} />}
                style={{ marginTop: 8 }}
              />
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  statusIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.sprout,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controls: { flexDirection: 'row', gap: 10, marginTop: 10, flexWrap: 'wrap' },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 24,
    marginBottom: 8,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  itemDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: radius.pill,
    backgroundColor: 'rgba(255,255,255,0.7)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.hairline,
  },
  chipOn: { backgroundColor: colors.leaf, borderColor: colors.leaf },
});
