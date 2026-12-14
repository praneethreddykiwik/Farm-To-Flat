/**
 * Calorie tracker — what did I actually eat today? (super-admin only for now)
 *
 * One screen: the day as a ring against the target, the three macros, the logging streak, and the
 * day's meals. Each meal has a "+" that opens one sheet — snap the plate, say you had the planned
 * meal, pick foods from the list, or mark it skipped. A logged meal opens to show every dish the
 * photo found, and can be corrected in one tap: bigger or smaller portion, how much oil went in,
 * drop a dish the camera got wrong.
 *
 * WHAT IT IS CAREFUL ABOUT
 *  • It asks first. Nothing is kept until the customer has read what is kept — the meals, the
 *    photographs (for a fixed number of days), and that each photo is sent to an AI service to be
 *    read — and said yes. That choice can be withdrawn here at any time.
 *  • It does not pretend. A photo cannot measure a meal, and misses cooking oil most of all, so every
 *    estimate comes with a range and the screen says plainly that this is not a medical device.
 *  • It does not scold. Going over the target does not turn anything red, and the streak forgives a
 *    missed day.
 *
 * Opened from the Planner tab, or straight from a meal-time reminder: `?slot=lunch&do=snap|had|skip`
 * carries the button the customer pressed on the notification.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { goBack } from '../src/lib/goBack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeInDown } from 'react-native-reanimated';
import {
  ArrowLeft,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronUp,
  Cookie,
  Flame,
  Moon,
  Plus,
  Sun,
  Sunrise,
  Trash2,
  X,
} from 'lucide-react-native';
import { Ambient, Body, Button, Chip, Glass, Label, Pressy, Small, Text, Title } from '../src/ui';
import { CalorieRing, MacroBar } from '../src/components/CalorieRing';
import { PlanVsPlate, WeekChart, WeekStrip, mondayOf } from '../src/components/TrackerCharts';
import { MealLogSheet } from '../src/components/MealLogSheet';
import { ProfileSheet } from '../src/components/ProfileSheet';
import { colors, fonts, radius } from '../src/theme';
import { selectPlannerAllowed, selectEffectiveRole } from '../src/features/role/roleSlice';
import {
  profileUpdated,
  selectMealsOn,
  selectProfile,
  selectScheduled,
} from '../src/features/plan/planSlice';
import { selectLanguage, showToast } from '../src/features/ui/uiSlice';
import {
  useMealCorrectMutation,
  useMealDayQuery,
  useMealDeleteMutation,
  useMealLogMutation,
  useMealRangeQuery,
  useMealStreakQuery,
} from '../src/api/api';
import { dailyTargets } from '../src/lib/nutrition';
import { pickPhoto } from '../src/lib/photoPicker';
import { settleMealReminder } from '../src/lib/mealReminders';
import { NOT_YET, mealIslandRoleOk, plannedLogFields } from '../src/lib/mealIsland';
import { askForMealIsland, mealIsland } from '../src/lib/mealIslandNative';
import { addDaysISO, formatDateShort, relativeDayLabel, todayISO } from '../src/lib/dates';
import { haptic } from '../src/lib/haptics';
import { t } from '../src/lib/i18n';

const SLOT_ORDER = ['breakfast', 'lunch', 'snack', 'dinner'];
// Labels below are KEYS into the translation table (src/lib/i18n-meal.js), read at render time.
const SLOT = {
  breakfast: { labelKey: 'mealSlot_breakfast', Icon: Sunrise, tint: colors.butter },
  lunch: { labelKey: 'mealSlot_lunch', Icon: Sun, tint: colors.mint },
  snack: { labelKey: 'mealSlot_snack', Icon: Cookie, tint: colors.blush },
  dinner: { labelKey: 'mealSlot_dinner', Icon: Moon, tint: colors.lilac },
};
const OIL = [
  ['none', 'mealOil_none'],
  ['light', 'mealOil_light'],
  ['normal', 'mealOil_normal'],
  ['heavy', 'mealOil_heavy'],
];
const CHECK_NOTE = {
  adjusted: 'mealCheck_adjusted',
  unverified: 'mealCheck_unverified',
  yours: 'mealCheck_yours',
};
// What the photo reader says about its own estimate; anything else is shown as it arrives.
const CONFIDENCE = ['low', 'medium', 'high'];
const n0 = (v) => Math.round(Number(v) || 0).toLocaleString('en-IN');

export default function MealTracker() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const params = useLocalSearchParams();
  const aiVisible = useSelector(selectPlannerAllowed);
  const lang = useSelector(selectLanguage);
  const profile = useSelector(selectProfile);
  const today = todayISO(); // the customer's day, in IST — not the UTC date
  // The day on screen. Opens on today, or on the day passed in (?date= from the meal calendar).
  const [date, setDate] = useState(() =>
    /^\d{4}-\d{2}-\d{2}$/.test(String(params.date || '')) ? String(params.date) : todayISO(),
  );
  const future = date > today;
  const planned = useSelector(selectMealsOn(date));
  const scheduled = useSelector(selectScheduled);
  // The calendar's figures per day, from the plan on this phone (also saved on the server).
  const planByDate = useMemo(() => {
    /** @type {Record<string, {kcal:number, protein:number, carbs:number, fat:number}>} */
    const m = {};
    for (const p of scheduled)
      for (const d of p.days || []) {
        const t = (m[d.date] ||= { kcal: 0, protein: 0, carbs: 0, fat: 0 });
        for (const meal of d.meals || []) {
          t.kcal += meal.totals?.kcal || 0;
          t.protein += meal.totals?.protein || 0;
          t.carbs += meal.totals?.carbs || 0;
          t.fat += meal.totals?.fat || 0;
        }
      }
    return m;
  }, [scheduled]);
  const weekFrom = mondayOf(date);
  const weekTo = addDaysISO(weekFrom, 6);
  const consented = !!profile.trackingConsentAt;
  const live = aiVisible && consented;

  const { data: day, isLoading } = useMealDayQuery(date, { skip: !live || future });
  const { data: streak } = useMealStreakQuery(today, { skip: !live });
  const { data: range } = useMealRangeQuery({ from: weekFrom, to: weekTo }, { skip: !live });
  const weekDays = range?.days || [];
  const thisDay = weekDays.find((d) => d.date === date);
  const plannedToday = planByDate[date] || thisDay?.planned || null;
  const [logMeal] = useMealLogMutation();
  const [correct] = useMealCorrectMutation();
  const [remove] = useMealDeleteMutation();
  const [busy, setBusy] = useState(/** @type {string|null} */ (null));
  const [open, setOpen] = useState(/** @type {string|null} */ (null));
  const sheet = useRef(null);
  const profileSheet = useRef(null);

  const logsBySlot = useMemo(() => {
    const m = {};
    for (const l of day?.logs || []) m[l.slot] = l;
    return m;
  }, [day]);
  const plannedBySlot = useMemo(() => {
    const m = {};
    for (const p of planned) m[p.slot] = { name: p.name, kcal: p.totals?.kcal || 0 };
    return m;
  }, [planned]);

  const targets = useMemo(() => dailyTargets(profile), [profile]);
  const totals = day?.summary?.totals || { kcal: 0, protein: 0, carbs: 0, fat: 0 };
  const retention = day?.photoRetentionDays || 35;
  const remindersOn = profile.mealReminders ?? planned.length > 0;
  // iPhone only, and only for the people the card is for (lib/mealIsland.js).
  const canShowIsland =
    mealIslandRoleOk(useSelector(selectEffectiveRole).role) && mealIsland.supported();

  const fail = useCallback(
    (e, fallback) =>
      dispatch(
        showToast({
          title: t('mealSaveFailTitle', lang),
          message: e?.data?.error?.message || fallback || t('mealPleaseTryAgain', lang),
          tone: 'error',
        }),
      ),
    [dispatch, lang],
  );

  /** Every way of logging a meal ends here. */
  const send = useCallback(
    async (slot, body) => {
      setBusy(slot);
      try {
        await logMeal({
          date,
          slot,
          ...plannedLogFields(plannedBySlot[slot]),
          ...body,
        }).unwrap();
        haptic.success();
        sheet.current?.close();
        if (body.mode !== 'skipped') setOpen(slot);
        if (date === today) settleMealReminder(date, slot); // answered — its reminder must not fire
      } catch (e) {
        haptic.error();
        fail(e, body.mode === 'photo' ? t('mealPhotoUnreadable', lang) : undefined);
      } finally {
        setBusy(null);
      }
    },
    [date, today, fail, logMeal, plannedBySlot, lang],
  );

  const snap = useCallback(
    /** @param {string} slot @param {'camera'|'library'} [source] */
    async (slot, source = 'camera') => {
      let shot = null;
      try {
        shot = await pickPhoto(source);
      } catch (e) {
        // camera refused: the gallery still works, and is better than a dead end
        if (e?.code === 'PERMISSION' && source === 'camera') {
          try {
            shot = await pickPhoto('library');
          } catch {
            shot = null;
          }
        } else fail(e, e?.message);
      }
      if (!shot) return;
      await send(slot, {
        mode: 'photo',
        imageBase64: shot.dataBase64,
        contentType: shot.contentType,
      });
    },
    [fail, send],
  );

  // Arrived from a reminder's action button, or from a button on the meal's Dynamic Island card:
  // do the thing that was pressed, once. Once per press: a card's link carries its own `n`, so the
  // same button on a later card is acted on even if this screen was still open underneath.
  const acted = useRef(/** @type {string|null} */ (null));
  useEffect(() => {
    if (!live || isLoading) return;
    const slot = SLOT_ORDER.includes(String(params.slot)) ? String(params.slot) : null;
    const act = String(params.do || '');
    if (!slot || !act) return;
    const press = `${slot}|${act}|${String(params.n || '')}`;
    if (acted.current === press) return;
    acted.current = press;
    // Deferred a beat: the camera (or the save) starts once this screen has finished arriving,
    // not in the middle of its first render. Deliberately not cleared on re-render — `acted` is
    // already set, so cancelling here would silently drop what the customer pressed.
    setTimeout(() => {
      // A card put up by hand can be for tomorrow: the same answer as the "+" on a day to come.
      if (future) dispatch(showToast({ ...NOT_YET, tone: 'neutral' }));
      else if (act === 'snap') snap(slot);
      else if (act === 'skip') send(slot, { mode: 'skipped' });
      else if (act === 'had') {
        if (plannedBySlot[slot]) send(slot, { mode: 'planned' });
        else sheet.current?.open(slot); // nothing planned to have "had" — ask what it was
      }
    }, 300);
  }, [
    live,
    isLoading,
    future,
    params.slot,
    params.do,
    params.n,
    snap,
    send,
    plannedBySlot,
    dispatch,
  ]);

  const adjust = async (log, body) => {
    setBusy(log.slot);
    try {
      await correct({ id: log.id, ...body }).unwrap();
      haptic.soft();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const del = async (log) => {
    setBusy(log.slot);
    try {
      await remove(log.id).unwrap();
      setOpen(null);
      dispatch(
        showToast({
          title: t('mealRemoved', lang),
          message: t('mealRemovedBody', lang),
          tone: 'neutral',
        }),
      );
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.root}>
      <Ambient intensity={0.6} />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 48,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Pressy
            onPress={() => goBack(router, '/(tabs)/plan')}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          <Title style={{ flex: 1, textAlign: 'center' }}>{t('mealTrackerTitle', lang)}</Title>
          {live ? (
            <Pressy
              onPress={() => {
                dispatch(profileUpdated({ mealReminders: !remindersOn }));
                dispatch(
                  showToast({
                    title: remindersOn ? t('mealRemindersOff', lang) : t('mealRemindersOn', lang),
                    message: remindersOn ? undefined : t('mealRemindersOnBody', lang),
                    tone: 'neutral',
                  }),
                );
              }}
              haptics="select"
              accessibilityRole="switch"
              accessibilityState={{ checked: remindersOn }}
              accessibilityLabel={t('mealRemindersA11y', lang)}
            >
              <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
                {remindersOn ? (
                  <Bell size={19} color={colors.leafDeep} />
                ) : (
                  <BellOff size={19} color={colors.ink3} />
                )}
              </Glass>
            </Pressy>
          ) : (
            <View style={{ width: 44 }} />
          )}
        </View>

        {live ? (
          <WeekStrip
            date={date}
            onSelect={(d) => {
              setDate(d);
              setOpen(null);
            }}
            days={weekDays}
            plannedOn={(d) => planByDate[d]?.kcal || 0}
          />
        ) : null}

        {!aiVisible ? (
          <Glass radius={radius.lg} innerStyle={styles.card} style={{ marginTop: 20 }}>
            <Body>{t('mealNotAvailable', lang)}</Body>
          </Glass>
        ) : !consented ? (
          <Consent
            lang={lang}
            retention={retention}
            onAgree={() => {
              dispatch(profileUpdated({ trackingConsentAt: new Date().toISOString() }));
              haptic.success();
            }}
            onDecline={() => goBack(router, '/(tabs)/plan')}
          />
        ) : (
          <>
            {/* the day */}
            <Animated.View entering={FadeInDown.duration(360)}>
              <Glass radius={radius.xl} innerStyle={styles.dayCard} style={{ marginTop: 18 }}>
                <Small muted style={{ marginBottom: 8 }}>
                  {relativeDayLabel(date)} · {formatDateShort(date)}
                </Small>
                <CalorieRing
                  eaten={future ? 0 : totals.kcal}
                  target={targets.kcal}
                  low={totals.kcalLow}
                  high={totals.kcalHigh}
                />
                <Pressy
                  onPress={() => profileSheet.current?.present()}
                  haptics="select"
                  accessibilityRole="button"
                  accessibilityLabel={t('mealChangeTargetA11y', lang)}
                  style={styles.edit}
                >
                  <Small style={{ fontFamily: fonts.bodyMedium }}>
                    {profile.age ? t('mealChangeTarget', lang) : t('mealSetTarget', lang)}
                  </Small>
                </Pressy>
                <View style={styles.macros}>
                  <MacroBar
                    label={t('mealCarbs', lang)}
                    value={totals.carbs}
                    target={targets.carbs}
                  />
                  <MacroBar label={t('mealFat', lang)} value={totals.fat} target={targets.fat} />
                  <MacroBar
                    label={t('mealProtein', lang)}
                    value={totals.protein}
                    target={targets.protein}
                  />
                </View>
              </Glass>
            </Animated.View>

            {/* plan vs plate: target, the calendar's plan, everything logged, photos on their own */}
            <PlanVsPlate
              target={targets.kcal}
              planned={plannedToday?.kcal || 0}
              eaten={future ? { kcal: 0 } : totals}
              photo={thisDay?.photo}
              plannedMacros={plannedToday}
              macroTargets={targets}
              future={future}
            />

            {/* the week, day against day */}
            <WeekChart
              days={
                weekDays.length
                  ? weekDays
                  : Array.from({ length: 7 }, (_, i) => ({ date: addDaysISO(weekFrom, i) }))
              }
              date={date}
              onSelect={(d) => {
                setDate(d);
                setOpen(null);
              }}
              targets={targets}
              plannedOn={(d) => planByDate[d] || null}
            />

            {/* the streak */}
            {streak ? <Streak streak={streak} lang={lang} /> : null}

            {/* the meals */}
            <Label style={{ marginTop: 26, marginBottom: 2 }}>
              {date === today
                ? t('mealTodaysMeals', lang)
                : future
                  ? t('mealPlannedMeals', lang)
                  : t('mealMealsOn', lang, { date: formatDateShort(date) })}
            </Label>
            {isLoading ? <ActivityIndicator color={colors.leaf} style={{ marginTop: 24 }} /> : null}
            {SLOT_ORDER.map((slot, i) => (
              <MealRow
                key={slot}
                lang={lang}
                index={i}
                slot={slot}
                planned={plannedBySlot[slot]}
                log={logsBySlot[slot]}
                busy={busy === slot}
                expanded={open === slot}
                onToggle={() => setOpen(open === slot ? null : slot)}
                onAdd={() =>
                  future
                    ? dispatch(showToast({ ...NOT_YET, tone: 'neutral' }))
                    : sheet.current?.open(slot)
                }
                onAdjust={adjust}
                onRetake={() => snap(slot)}
                onDelete={del}
              />
            ))}

            {canShowIsland && !future ? (
              <Button
                title={t('libShowOnIsland', lang)}
                variant="ghost"
                onPress={askForMealIsland}
                style={{ marginTop: 14 }}
              />
            ) : null}

            <Small muted style={styles.fine}>
              {t('mealFinePrint', lang, { days: retention })}
            </Small>
            <Pressy
              onPress={() => {
                dispatch(profileUpdated({ trackingConsentAt: null, mealReminders: false }));
                dispatch(
                  showToast({
                    title: t('mealTrackingOff', lang),
                    message: t('mealTrackingOffBody', lang),
                    tone: 'neutral',
                  }),
                );
              }}
              haptics="select"
              accessibilityRole="button"
              style={{
                marginTop: 14,
                alignSelf: 'center',
                minHeight: 44,
                justifyContent: 'center',
              }}
            >
              <Small color={colors.ink2} style={{ textDecorationLine: 'underline' }}>
                {t('mealStopTracking', lang)}
              </Small>
            </Pressy>
          </>
        )}
      </ScrollView>

      <MealLogSheet
        ref={sheet}
        labelFor={(s) => t(SLOT[s].labelKey, lang)}
        plannedFor={(s) => plannedBySlot[s] || null}
        busy={!!busy}
        onPhoto={(s, source) => snap(s, source)}
        onPlanned={(s) => send(s, { mode: 'planned' })}
        onPicks={(s, picks) =>
          send(s, { mode: 'pick', picks, append: !!logsBySlot[s]?.items?.length })
        }
        onSkip={(s) => send(s, { mode: 'skipped' })}
      />
      <ProfileSheet ref={profileSheet} />
    </View>
  );
}

/** What we keep, said before we keep it. */
function Consent({ lang, retention, onAgree, onDecline }) {
  const lines = [
    [t('mealConsent1Head', lang), t('mealConsent1Body', lang)],
    [t('mealConsent2Head', lang), t('mealConsent2Body', lang, { days: retention })],
    [t('mealConsent3Head', lang), t('mealConsent3Body', lang)],
    [t('mealConsent4Head', lang), t('mealConsent4Body', lang)],
  ];
  return (
    <Animated.View entering={FadeInDown.duration(360)}>
      <Glass radius={radius.xl} innerStyle={{ padding: 20 }} style={{ marginTop: 20 }}>
        <Text style={styles.consentTitle}>{t('mealConsentTitle', lang)}</Text>
        <Body muted style={{ marginTop: 6 }}>
          {t('mealConsentIntro', lang)}
        </Body>
        <View style={{ marginTop: 16, gap: 14 }}>
          {lines.map(([head, rest]) => (
            <View key={head} style={styles.consentRow}>
              <View style={styles.consentDot} />
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium">{head}</Text>
                <Small muted style={{ marginTop: 1 }}>
                  {rest}
                </Small>
              </View>
            </View>
          ))}
        </View>
        <Small color={colors.ink2} style={{ marginTop: 16 }}>
          {t('mealConsentOutro', lang)}
        </Small>
        <Button title={t('mealConsentAgree', lang)} onPress={onAgree} style={{ marginTop: 18 }} />
        <Button
          title={t('plannerNudgeLater', lang)}
          variant="ghost"
          onPress={onDecline}
          style={{ marginTop: 6 }}
        />
      </Glass>
    </Animated.View>
  );
}

function Streak({ streak, lang }) {
  return (
    <Animated.View entering={FadeInDown.delay(80).duration(360)}>
      <Glass radius={radius.lg} innerStyle={styles.card} style={{ marginTop: 12 }}>
        <View style={styles.streakHead}>
          <View style={[styles.flame, streak.current > 0 && { backgroundColor: colors.amberSoft }]}>
            <Flame size={20} color={streak.current > 0 ? colors.amber : colors.ink3} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium">
              {streak.current > 0
                ? t('mealStreakDays', lang, { n: streak.current })
                : streak.best > 0
                  ? t('mealStreakRestart', lang)
                  : t('mealStreakStart', lang)}
            </Text>
            <Small muted>
              {t(streak.best > streak.current ? 'mealStreakWeekBest' : 'mealStreakWeek', lang, {
                done: streak.daysThisWeek,
                goal: streak.weeklyGoal,
                best: streak.best,
              })}
            </Small>
          </View>
          {streak.goalMet ? (
            <View style={styles.goal}>
              <Check size={13} color={colors.leafDeep} />
              <Small color={colors.leafDeep}>{t('mealWeekDone', lang)}</Small>
            </View>
          ) : null}
        </View>
        <View
          style={styles.week}
          accessible
          accessibilityLabel={t('mealStreakA11y', lang, { n: streak.daysThisWeek })}
        >
          {streak.week.map((d) => {
            const [y, m, dd] = d.date.split('-').map(Number);
            const wd = new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
            return (
              <View key={d.date} style={styles.weekDay}>
                <View style={[styles.weekDot, d.logged && styles.weekDotOn]}>
                  {d.logged ? <Check size={13} color={colors.inkOnDark} /> : null}
                </View>
                <Small muted style={{ fontSize: 11 }}>
                  {t(`mealWd${wd}`, lang)}
                </Small>
              </View>
            );
          })}
        </View>
        {streak.restDaysUsed > 0 ? (
          <Small muted style={{ marginTop: 10, fontSize: 11.5 }}>
            {t('mealStreakRest', lang)}
          </Small>
        ) : null}
      </Glass>
    </Animated.View>
  );
}

function MealRow({
  lang,
  index,
  slot,
  planned,
  log,
  busy,
  expanded,
  onToggle,
  onAdd,
  onAdjust,
  onRetake,
  onDelete,
}) {
  const { labelKey, Icon, tint } = SLOT[slot];
  const label = t(labelKey, lang);
  const skipped = log?.status === 'SKIPPED';
  const eaten = log && !skipped;
  const items = Array.isArray(log?.items) ? log.items : [];
  const kcal = eaten ? (log.actualKcal != null ? log.actualKcal : log.plannedKcal) : null;
  const oilNow = items.find((it) => it.dish === 'added-fat');
  const oilLevel = !oilNow
    ? null
    : oilNow.grams <= 5
      ? 'light'
      : oilNow.grams <= 10
        ? 'normal'
        : 'heavy';
  const loggedText = kcal != null ? `${n0(kcal)} kcal` : t('mealLogged', lang);
  const confidence = log?.confidence || 'low';

  return (
    <Animated.View entering={FadeInDown.delay(140 + index * 50).duration(340)}>
      <Glass radius={radius.lg} innerStyle={{ padding: 0 }} style={{ marginTop: 10 }}>
        <Pressy
          onPress={eaten && items.length ? onToggle : onAdd}
          haptics="select"
          scale={0.99}
          accessibilityRole="button"
          accessibilityLabel={
            eaten && kcal != null
              ? t('mealRowA11yLogged', lang, { label, kcal: n0(kcal) })
              : skipped
                ? t('mealRowA11ySkipped', lang, { label })
                : t('mealRowA11yNone', lang, { label })
          }
          style={styles.mealHead}
        >
          <View style={[styles.mealIcon, { backgroundColor: tint }]}>
            <Icon size={20} color={colors.ink} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium">{label}</Text>
            <Small muted numberOfLines={1}>
              {eaten
                ? log.source === 'plan'
                  ? t('mealAsPlanned', lang, { text: loggedText })
                  : loggedText
                : skipped
                  ? t('mealSkipped', lang)
                  : planned
                    ? t('mealPlannedName', lang, { name: planned.name })
                    : t('mealNotLogged', lang)}
            </Small>
          </View>
          {busy ? (
            <ActivityIndicator color={colors.leaf} />
          ) : eaten && items.length ? (
            expanded ? (
              <ChevronUp size={20} color={colors.ink3} />
            ) : (
              <ChevronDown size={20} color={colors.ink3} />
            )
          ) : (
            <View style={[styles.plus, (eaten || skipped) && styles.plusDone]}>
              {eaten ? (
                <Check size={18} color={colors.leafDeep} />
              ) : skipped ? (
                <X size={18} color={colors.ink3} />
              ) : (
                <Plus size={20} color={colors.inkOnDark} />
              )}
            </View>
          )}
        </Pressy>

        {eaten && items.length && expanded ? (
          <View style={styles.detail}>
            {items.map((it, k) => (
              <View key={`${it.name}-${k}`} style={styles.itemRow}>
                <View style={{ flex: 1 }}>
                  <Small numberOfLines={1} style={{ color: colors.ink }}>
                    {it.name}
                    {it.grams ? ` · ${it.grams} g` : ''}
                  </Small>
                  {CHECK_NOTE[it.check] ? (
                    <Small muted style={{ fontSize: 11 }}>
                      {t(CHECK_NOTE[it.check], lang)}
                    </Small>
                  ) : null}
                </View>
                {it.kcal != null ? (
                  <Small muted style={styles.tab}>
                    {n0(it.kcal)} kcal
                  </Small>
                ) : null}
                {it.dish !== 'added-fat' && items.length > 1 ? (
                  <Pressy
                    onPress={() => onAdjust(log, { removeItem: k })}
                    disabled={busy}
                    haptics="select"
                    accessibilityLabel={t('mealRemoveItem', lang, { name: it.name })}
                    style={styles.removeItem}
                  >
                    <X size={15} color={colors.ink3} />
                  </Pressy>
                ) : (
                  <View style={{ width: 8 }} />
                )}
              </View>
            ))}

            {log.totals ? (
              <View style={styles.totals}>
                <Small muted style={styles.tab}>
                  {t('mealMacroLine', lang, {
                    carbs: Math.round(log.totals.carbs),
                    fat: Math.round(log.totals.fat),
                    protein: Math.round(log.totals.protein),
                  })}
                </Small>
                {log.source === 'photo' ? (
                  <Small muted style={{ marginTop: 3 }}>
                    {t('mealLikelyRange', lang, {
                      low: n0(log.totals.kcalLow),
                      high: n0(log.totals.kcalHigh),
                      conf: CONFIDENCE.includes(confidence)
                        ? t(`mealConf_${confidence}`, lang)
                        : confidence,
                    })}
                  </Small>
                ) : null}
                {log.note ? (
                  <Small muted style={{ marginTop: 3 }}>
                    {log.note}
                  </Small>
                ) : null}
              </View>
            ) : null}

            <Label style={{ marginTop: 14 }}>{t('mealPortionRight', lang)}</Label>
            <View style={styles.chips}>
              <Chip label={t('mealSmaller', lang)} onPress={() => onAdjust(log, { scale: 0.75 })} />
              <Chip label={t('mealBigger', lang)} onPress={() => onAdjust(log, { scale: 1.25 })} />
            </View>
            {/* Asked of a PHOTO only. A photo cannot see the oil a dish was cooked in, which is the
                biggest thing it gets wrong. A food picked from the list already carries a typical
                recipe's oil in its number — asking again would count it twice. */}
            {log.source === 'photo' ? (
              <>
                <Label style={{ marginTop: 14 }}>{t('mealOilQuestion', lang)}</Label>
                <View style={styles.chips}>
                  {OIL.map(([key, text]) => (
                    <Chip
                      key={key}
                      label={t(text, lang)}
                      selected={oilLevel === key}
                      onPress={() => onAdjust(log, { oil: key })}
                    />
                  ))}
                </View>
              </>
            ) : null}

            <View style={styles.rowActions}>
              <Pressy
                onPress={onAdd}
                haptics="select"
                accessibilityRole="button"
                style={styles.linkBtn}
              >
                <Small color={colors.leafDeep} style={{ fontFamily: fonts.bodyMedium }}>
                  {t('mealAddMore', lang)}
                </Small>
              </Pressy>
              <Pressy
                onPress={onRetake}
                haptics="select"
                accessibilityRole="button"
                style={styles.linkBtn}
              >
                <Small color={colors.leafDeep} style={{ fontFamily: fonts.bodyMedium }}>
                  {log.source === 'photo' ? t('mealRetakePhoto', lang) : t('mealUsePhoto', lang)}
                </Small>
              </Pressy>
              <Pressy
                onPress={() => onDelete(log)}
                haptics="select"
                accessibilityRole="button"
                accessibilityLabel={t('mealDeleteA11y', lang, { slot: label.toLowerCase() })}
                style={[styles.linkBtn, styles.deleteBtn]}
              >
                <Trash2 size={15} color={colors.tomato} />
                <Small color={colors.tomato} style={{ fontFamily: fonts.bodyMedium }}>
                  {t('mealDelete', lang)}
                </Small>
              </Pressy>
            </View>
          </View>
        ) : null}

        {(eaten && !items.length) || skipped ? (
          <View style={styles.thin}>
            <Pressy
              onPress={onAdd}
              haptics="select"
              accessibilityRole="button"
              style={styles.linkBtn}
            >
              <Small color={colors.leafDeep} style={{ fontFamily: fonts.bodyMedium }}>
                {skipped ? t('mealActuallyAte', lang) : t('mealAddPhotoCheck', lang)}
              </Small>
            </Pressy>
            <Pressy
              onPress={() => onDelete(log)}
              haptics="select"
              accessibilityRole="button"
              accessibilityLabel={t('mealClearA11y', lang, { slot: label.toLowerCase() })}
              style={[styles.linkBtn, { marginLeft: 'auto' }]}
            >
              <Small muted>{t('mealClear', lang)}</Small>
            </Pressy>
          </View>
        ) : null}
      </Glass>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  card: { padding: 16 },
  dayCard: { padding: 20, alignItems: 'center' },
  edit: {
    marginTop: 12,
    minHeight: 44,
    paddingHorizontal: 18,
    justifyContent: 'center',
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255,255,255,0.6)',
  },
  macros: { flexDirection: 'row', alignSelf: 'stretch', marginTop: 20 },
  streakHead: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  flame: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.canvasDeep,
  },
  goal: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.leafSoft,
  },
  week: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 14 },
  weekDay: { alignItems: 'center', gap: 4 },
  weekDot: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.canvasDeep,
  },
  weekDotOn: { backgroundColor: colors.leaf },
  mealHead: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, minHeight: 72 },
  mealIcon: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plus: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.night,
  },
  plusDone: { backgroundColor: colors.canvasDeep },
  detail: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
    paddingTop: 10,
  },
  // Each item is a name line and, often, a note line under it. Without the padding the note of one
  // row sat against the name of the next and read as belonging to it.
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    paddingVertical: 2,
  },
  removeItem: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -10,
  },
  tab: { fontVariant: ['tabular-nums'] },
  totals: {
    marginTop: 8,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.hairline,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 18, marginTop: 14 },
  thin: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingBottom: 6,
    marginTop: -6,
  },
  linkBtn: { minHeight: 44, justifyContent: 'center' },
  // A row (icon + word), so it needs its own cross-axis centring — without it "Delete" rode
  // higher than the two links beside it.
  deleteBtn: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 6 },
  fine: { marginTop: 22, fontSize: 11.5, lineHeight: 17 },
  consentTitle: {
    fontFamily: fonts.display,
    fontSize: 26,
    lineHeight: 30,
    color: colors.ink,
    letterSpacing: -0.4,
  },
  consentRow: { flexDirection: 'row', gap: 12 },
  consentDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.leaf, marginTop: 8 },
});
