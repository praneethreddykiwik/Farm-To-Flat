import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDispatch, useSelector } from 'react-redux';
import Animated, { FadeIn, FadeInDown, LinearTransition } from 'react-native-reanimated';
import { ArrowLeft, BellOff, Camera, ChevronRight, Trash2 } from 'lucide-react-native';
import {
  Ambient,
  Button,
  Chip,
  Display,
  EmptyState,
  Glass,
  Label,
  Mono,
  Pressy,
  Small,
  Text,
} from '../src/ui';
import { MealCard } from '../src/components/MealCard';
import { PlanShoppingList } from '../src/components/PlanShoppingList';
import { NutritionBars } from '../src/components/NutritionBars';
import { ConfirmBanner } from '../src/components/ConfirmBanner';
import { ScoreBar } from '../src/components/ScoreBar';
import { useGetCatalogQuery, useMealRangeQuery } from '../src/api/api';
import { selectLanguage } from '../src/features/ui/uiSlice';
import { t } from '../src/lib/i18n';
import { selectPlannerAllowed } from '../src/features/role/roleSlice';
import { dayToggled, planUnscheduled, selectScheduled } from '../src/features/plan/planSlice';
import { cancelReminders } from '../src/lib/reminders';
import {
  addDaysISO,
  dayNumber,
  dayShort,
  formatDateShort,
  monthShort,
  relativeDayLabel,
  todayISO,
  weekdayOf,
} from '../src/lib/dates';
import { colors, fonts, radius } from '../src/theme';

const VIEWS = [
  ['day', 'buyCalDay'],
  ['week', 'buyCalWeek'],
  ['month', 'buyCalMonth'],
];

/** "Today" / "Tomorrow" in the reader's language; any other day keeps the label lib/dates gives. */
const dayLabel = (iso, lang) => {
  const label = relativeDayLabel(iso);
  if (label === 'Today') return t('buyToday', lang);
  if (label === 'Tomorrow') return t('buyTomorrow', lang);
  return label;
};

export default function Calendar() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const dispatch = useDispatch();
  const lang = useSelector(selectLanguage);
  const scheduled = useSelector(selectScheduled);
  const catalog = useGetCatalogQuery();
  const productsById = useMemo(
    () => Object.fromEntries((catalog.data?.products || []).map((p) => [p.id, p])),
    [catalog.data],
  );
  const [view, setView] = useState('week');
  const [selected, setSelected] = useState(() => {
    // Open on the next planned day so the customer lands on their meals, not an empty day.
    const today = todayISO();
    const upcoming = scheduled
      .flatMap((p) => p.days.map((d) => d.date))
      .filter((d) => d >= today)
      .sort()[0];
    return upcoming || today;
  });

  // date → meals (with plan refs)
  const byDate = useMemo(() => {
    const m = {};
    scheduled.forEach((p) =>
      p.days.forEach(
        (d) =>
          (m[d.date] = [
            ...(m[d.date] || []),
            ...d.meals.map((meal) => ({ ...meal, planId: p.id, planTitle: p.title })),
          ]),
      ),
    );
    return m;
  }, [scheduled]);

  const anchor = selected;
  const weekStart = addDaysISO(anchor, -((weekdayOf(anchor) + 6) % 7)); // Monday
  const weekDays = Array.from({ length: 7 }, (_, i) => addDaysISO(weekStart, i));
  const monthStart = `${anchor.slice(0, 8)}01`;
  const firstWeekday = (weekdayOf(monthStart) + 6) % 7;
  const monthCells = Array.from({ length: 42 }, (_, i) => addDaysISO(monthStart, i - firstWeekday));

  // What was actually eaten, next to the plan — from the calorie tracker's logs on the server.
  const tracking = useSelector(selectPlannerAllowed);
  const { data: eatenWeek } = useMealRangeQuery(
    { from: weekStart, to: addDaysISO(weekStart, 6) },
    { skip: !tracking },
  );
  const eatenDay = eatenWeek?.days?.find((d) => d.date === selected);

  const dayMeals = byDate[selected] || [];
  const dayItems = dayMeals.flatMap((m) => m.items);
  const dayShopping = Object.entries(
    dayItems.reduce((a, it) => ({ ...a, [it.productId]: (a[it.productId] || 0) + it.grams }), {}),
  ).map(([productId, grams]) => ({ productId, grams }));
  const dayPlan = scheduled.find((p) => p.days.some((d) => d.date === selected));
  const targets = dayPlan?.targets;
  const dayTotals = dayMeals.reduce(
    (t, m) => ({
      kcal: t.kcal + m.totals.kcal,
      protein: t.protein + m.totals.protein,
      carbs: t.carbs + m.totals.carbs,
      fat: t.fat + m.totals.fat,
      fibre: t.fibre + m.totals.fibre,
    }),
    { kcal: 0, protein: 0, carbs: 0, fat: 0, fibre: 0 },
  );

  const activePlan = scheduled.find((p) => p.days.some((d) => d.date === selected));
  const doneToday = !!activePlan?.completed?.includes(selected);
  const progressOf = (p) => ({ done: (p.completed || []).length, total: p.days.length });

  const remove = async (plan) => {
    await cancelReminders(plan.reminderIds);
    dispatch(planUnscheduled(plan.id));
  };

  /** @param {{ d: string, big?: boolean }} props */
  const DayCell = ({ d, big = false }) => {
    const has = (byDate[d] || []).length;
    const active = d === selected;
    const inMonth = d.slice(0, 7) === anchor.slice(0, 7);
    return (
      <Pressy onPress={() => setSelected(d)} haptics="select" style={{ flex: 1 }}>
        <View
          style={[
            styles.cell,
            big && styles.cellBig,
            active && styles.cellActive,
            !inMonth && view === 'month' && { opacity: 0.35 },
          ]}
        >
          {big ? (
            <Small color={active ? 'rgba(243,245,239,0.7)' : colors.ink3} style={{ fontSize: 10 }}>
              {dayShort(d).toUpperCase()}
            </Small>
          ) : null}
          <Text
            style={{
              fontFamily: fonts.display,
              fontSize: big ? 20 : 15,
              color: active ? colors.sprout : d === todayISO() ? colors.leafDeep : colors.ink,
            }}
          >
            {dayNumber(d)}
          </Text>
          <View style={styles.dots}>
            {Array.from({ length: Math.min(3, has) }).map((_, i) => (
              <View
                key={i}
                style={[styles.dotSm, { backgroundColor: active ? colors.sprout : colors.leaf }]}
              />
            ))}
          </View>
        </View>
      </Pressy>
    );
  };

  return (
    <View style={styles.root}>
      <Ambient />
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 8,
          paddingHorizontal: 20,
          paddingBottom: insets.bottom + 60,
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Pressy
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/plan'))}
            haptics="select"
            accessibilityLabel={t('back', lang)}
          >
            <Glass radius={radius.pill} innerStyle={styles.iconBtn}>
              <ArrowLeft size={20} color={colors.ink} />
            </Glass>
          </Pressy>
          <Display>{t('buyCalTitle', lang)}</Display>
        </View>

        <ConfirmBanner style={{ marginTop: 16 }} />

        <View style={[styles.chips, { marginTop: 16 }]}>
          {VIEWS.map(([k, l]) => (
            <Chip key={k} label={t(l, lang)} selected={view === k} onPress={() => setView(k)} />
          ))}
          <View style={{ flex: 1 }} />
          <Pressy onPress={() => setSelected(todayISO())} haptics="select">
            <Small color={colors.leafDeep}>{t('buyToday', lang)}</Small>
          </Pressy>
        </View>

        <Animated.View layout={LinearTransition.springify().damping(18)} style={{ marginTop: 14 }}>
          <Glass radius={radius.lg} innerStyle={{ padding: 10 }}>
            <View style={styles.monthHead}>
              <Pressy
                onPress={() => setSelected(addDaysISO(selected, view === 'month' ? -30 : -7))}
                haptics="select"
                style={styles.nav}
                accessibilityLabel={
                  view === 'month' ? t('buyCalPrevMonth', lang) : t('buyCalPrevWeek', lang)
                }
              >
                <Text variant="bodyMedium">‹</Text>
              </Pressy>
              <Text variant="bodyMedium">
                {monthShort(anchor)} {anchor.slice(0, 4)}
              </Text>
              <Pressy
                onPress={() => setSelected(addDaysISO(selected, view === 'month' ? 30 : 7))}
                haptics="select"
                style={styles.nav}
                accessibilityLabel={
                  view === 'month' ? t('buyCalNextMonth', lang) : t('buyCalNextWeek', lang)
                }
              >
                <Text variant="bodyMedium">›</Text>
              </Pressy>
            </View>
            {view === 'month' ? (
              <View style={{ gap: 6 }}>
                <View style={styles.weekRow}>
                  {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((w, i) => (
                    <Small key={i} muted center style={{ flex: 1, fontSize: 10 }}>
                      {w}
                    </Small>
                  ))}
                </View>
                {Array.from({ length: 6 }, (_, r) => (
                  <View key={r} style={styles.weekRow}>
                    {monthCells.slice(r * 7, r * 7 + 7).map((d) => (
                      <DayCell key={d} d={d} />
                    ))}
                  </View>
                ))}
              </View>
            ) : (
              <View style={styles.weekRow}>
                {weekDays.map((d) => (
                  <DayCell key={d} d={d} big />
                ))}
              </View>
            )}
          </Glass>
        </Animated.View>

        <View style={styles.dayHead}>
          <View style={{ flex: 1, marginRight: 12 }}>
            <Label>{dayLabel(selected, lang)}</Label>
            <Text style={styles.dayTitle} numberOfLines={1}>
              {formatDateShort(selected)}
            </Text>
          </View>
          {dayMeals.length ? (
            <Mono color={colors.leafDeep} style={{ fontSize: 12, flexShrink: 0 }} numberOfLines={1}>
              {t('buyCalKcalProtein', lang, { kcal: dayTotals.kcal, protein: dayTotals.protein })}
            </Mono>
          ) : null}
        </View>

        {tracking && selected <= todayISO() ? (
          <Pressy
            onPress={() => router.push({ pathname: '/meal-checkin', params: { date: selected } })}
            haptics="select"
            accessibilityRole="button"
            accessibilityLabel={t('buyCalOpenTracker', lang)}
            style={{ marginBottom: 10 }}
          >
            <Glass radius={radius.lg} innerStyle={styles.eaten}>
              <View style={{ flex: 1, gap: 2 }}>
                <Small muted>{t('buyCalEatenFrom', lang)}</Small>
                <Text variant="bodyMedium">
                  {eatenDay?.mealsLogged
                    ? dayMeals.length
                      ? t('buyCalEatenOfPlanned', lang, {
                          kcal: eatenDay.eaten.kcal,
                          planned: dayTotals.kcal,
                        })
                      : t('buyCalEaten', lang, { kcal: eatenDay.eaten.kcal })
                    : t('buyCalNothingLogged', lang)}
                </Text>
                {eatenDay?.photo?.meals ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <Camera size={13} color={colors.amber} />
                    <Small muted>
                      {t('buyCalPhotosRead', lang, {
                        kcal: eatenDay.photo.kcal,
                        low: eatenDay.photo.kcalLow,
                        high: eatenDay.photo.kcalHigh,
                      })}
                    </Small>
                  </View>
                ) : null}
              </View>
              <ChevronRight size={18} color={colors.ink3} />
            </Glass>
          </Pressy>
        ) : null}

        {dayMeals.length === 0 ? (
          <EmptyState
            title={t('buyCalNothingPlanned', lang)}
            message={t('buyCalNothingPlannedBody', lang)}
            action={{
              title: t('buyCalBuildPlan', lang),
              onPress: () => router.replace('/(tabs)/plan'),
            }}
          />
        ) : (
          <Animated.View entering={FadeIn.duration(240)} style={{ gap: 10 }}>
            {targets ? (
              <Glass radius={radius.lg} innerStyle={{ padding: 16 }}>
                <NutritionBars totals={dayTotals} targets={targets} />
              </Glass>
            ) : null}
            {dayMeals.map((m, i) => (
              <MealCard
                key={`${m.planId}-${i}`}
                meal={m}
                productsById={productsById}
                index={i}
                compact
              />
            ))}
            <Label style={{ marginTop: 12, marginBottom: 6 }}>{t('buyCalOrderForDay', lang)}</Label>
            <PlanShoppingList
              shopping={dayShopping}
              productsById={productsById}
              household={dayPlan?.household}
            />
            {activePlan && selected > todayISO() ? (
              <View style={{ marginTop: 14 }}>
                <Button
                  title={
                    activePlan.ordered?.includes(selected)
                      ? t('buyCalOrderedView', lang)
                      : t('buyCalConfirmOrderDay', lang)
                  }
                  variant={activePlan.ordered?.includes(selected) ? 'glass' : 'accent'}
                  onPress={() =>
                    router.push({ pathname: '/confirm/[date]', params: { date: selected } })
                  }
                  style={{ marginBottom: 10 }}
                />
              </View>
            ) : null}
            {activePlan ? (
              <View style={{ marginTop: 0 }}>
                <Button
                  title={doneToday ? t('buyCalMarkedDone', lang) : t('buyCalFollowed', lang)}
                  variant={doneToday ? 'glass' : 'primary'}
                  onPress={() => dispatch(dayToggled({ id: activePlan.id, date: selected }))}
                />
              </View>
            ) : null}
          </Animated.View>
        )}

        {scheduled.length ? (
          <View style={{ marginTop: 28 }}>
            <Label style={{ marginBottom: 8 }}>{t('buyCalYourPlans', lang)}</Label>
            {scheduled.map((p, i) => (
              <Animated.View
                key={p.id}
                entering={FadeInDown.delay(i * 50).duration(300)}
                style={{ marginBottom: 10 }}
              >
                <Glass radius={radius.lg} innerStyle={styles.planRow}>
                  <View style={{ flex: 1, gap: 10 }}>
                    <ScoreBar
                      percent={(progressOf(p).done / progressOf(p).total) * 100}
                      label={t('buyCalDaysDone', lang, {
                        done: progressOf(p).done,
                        total: progressOf(p).total,
                      })}
                      color={colors.leaf}
                    />
                    <Text variant="bodyMedium">{p.title}</Text>
                    <Small muted>
                      {t(p.days.length > 1 ? 'buyCalRangeMany' : 'buyCalRangeOne', lang, {
                        from: formatDateShort(p.startDate),
                        to: formatDateShort(p.days[p.days.length - 1].date),
                        n: p.days.length,
                      })}
                      {p.reminderIds?.length
                        ? ` · ${t(
                            p.reminderIds.length > 1 ? 'buyCalReminderMany' : 'buyCalReminderOne',
                            lang,
                            { n: p.reminderIds.length },
                          )}`
                        : ''}
                    </Small>
                  </View>
                  {!p.reminderIds?.length ? <BellOff size={16} color={colors.ink3} /> : null}
                  <Pressy
                    onPress={() => remove(p)}
                    haptics="select"
                    accessibilityLabel={t('buyCalRemovePlan', lang)}
                    style={{ padding: 6 }}
                  >
                    <Trash2 size={18} color={colors.ink3} />
                  </Pressy>
                </Glass>
              </Animated.View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  eaten: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  root: { flex: 1, backgroundColor: colors.canvas },
  header: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  monthHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    paddingBottom: 8,
  },
  nav: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  weekRow: { flexDirection: 'row', gap: 4 },
  cell: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    borderRadius: 12,
    minHeight: 40,
  },
  cellBig: {
    paddingVertical: 10,
    backgroundColor: 'rgba(255,255,255,0.55)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.8)',
  },
  cellActive: { backgroundColor: colors.night, borderColor: colors.night },
  dots: { flexDirection: 'row', gap: 3, marginTop: 3, height: 5 },
  dotSm: { width: 5, height: 5, borderRadius: 3 },
  dayHead: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginTop: 22,
    marginBottom: 10,
  },
  dayTitle: {
    fontFamily: fonts.display,
    fontSize: 24,
    lineHeight: 28,
    color: colors.ink,
    marginTop: 2,
  },
  planRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14 },
});
